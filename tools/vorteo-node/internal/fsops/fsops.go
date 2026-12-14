// Package fsops implements profile-enforced remote filesystem operations
// (list, stat, read, write, edit, glob, search, mkdir, delete) with audit logging,
// Go 1.24 os.OpenRoot kernel jails, and privilege-dropped multi-tenant helper execution.
package fsops

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"syscall"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/audit"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/profile"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/sys"
)

const (
	maxReadBytes   = 2 * 1024 * 1024 // 2 MiB inline read cap
	maxSearchFiles = 5000
	maxSearchHits  = 200
	defaultMaxList = 500
)

// HelperRequest is the JSON stdin payload for `vorteo-node _fs-helper fs`.
type HelperRequest struct {
	Access  profile.AccessContext `json:"access"`
	Request protocol.FSRequest    `json:"request"`
}

// HelperResponse is the JSON stdout payload for `vorteo-node _fs-helper fs`.
type HelperResponse struct {
	Response protocol.FSResponse `json:"response"`
	Error    string              `json:"error,omitempty"`
}

// Handler executes audited, profile-scoped filesystem requests.
type Handler struct {
	auditLog  *audit.Logger
	HelperBin string // optional override for testing; defaults to os.Executable()
}

// New creates a new filesystem operations handler.
func New(aud *audit.Logger) *Handler {
	return &Handler{auditLog: aud}
}

// Execute validates capabilities and profile boundaries, logs audit intent before mutations,
// and executes req (dropping privileges via `_fs-helper` in multi-tenant-system).
func (h *Handler) Execute(access profile.AccessContext, req protocol.FSRequest) (protocol.FSResponse, error) {
	isWrite := req.Action == "write" || req.Action == "edit" || req.Action == "mkdir" || req.Action == "delete"
	neededCap := protocol.CapFSRead
	if isWrite {
		neededCap = protocol.CapFSWrite
	}
	if err := access.RequireCapability(neededCap); err != nil {
		return protocol.FSResponse{}, err
	}
	switch req.Action {
	case "list", "stat", "read", "write", "edit", "glob", "search", "mkdir", "delete":
	default:
		return protocol.FSResponse{}, fmt.Errorf("unknown fs action: %q", req.Action)
	}

	resolved, err := access.ResolvePath(req.Path)
	if err != nil {
		_, _ = h.auditLog.Append(audit.Event{
			Action:      "fs." + req.Action,
			Decision:    "denied",
			Reason:      err.Error(),
			HostID:      access.Peer.HostID,
			Tenant:      access.Peer.Tenant,
			WorkspaceID: req.Attribution.WorkspaceID,
			AgentID:     req.Attribution.AgentID,
			ThreadID:    req.Attribution.ThreadID,
			RequestID:   req.Attribution.RequestID,
			Path:        req.Path,
		})
		return protocol.FSResponse{}, err
	}

	// Log-before-mutate: append signed audit intent BEFORE any destructive filesystem operation
	// so strict witness failures block the mutation completely.
	if isWrite {
		if _, audErr := h.auditLog.Append(audit.Event{
			Action:      "fs." + req.Action,
			Decision:    "intent",
			HostID:      access.Peer.HostID,
			Tenant:      access.Peer.Tenant,
			WorkspaceID: req.Attribution.WorkspaceID,
			AgentID:     req.Attribution.AgentID,
			ThreadID:    req.Attribution.ThreadID,
			RequestID:   req.Attribution.RequestID,
			Path:        resolved,
		}); audErr != nil {
			return protocol.FSResponse{}, fmt.Errorf("audit refused fs %s: %w", req.Action, audErr)
		}
	}

	var resp protocol.FSResponse
	if access.Profile == protocol.ProfileMultiTenantSystem {
		resp, err = h.executeViaHelper(access, req)
	} else {
		resp, err = ExecuteLocal(access, req)
	}

	decision := "allowed"
	reason := ""
	if err != nil {
		decision = "error"
		reason = err.Error()
	}
	if _, audErr := h.auditLog.Append(audit.Event{
		Action:      "fs." + req.Action,
		Decision:    decision,
		Reason:      reason,
		HostID:      access.Peer.HostID,
		Tenant:      access.Peer.Tenant,
		WorkspaceID: req.Attribution.WorkspaceID,
		AgentID:     req.Attribution.AgentID,
		ThreadID:    req.Attribution.ThreadID,
		RequestID:   req.Attribution.RequestID,
		Path:        resolved,
		Bytes:       resp.Bytes,
		SHA256:      resp.SHA256,
	}); audErr != nil && err == nil {
		return protocol.FSResponse{}, fmt.Errorf("audit witness error: %w", audErr)
	}
	return resp, err
}

// RunHelper implements `vorteo-node _fs-helper fs`, reading a JSON HelperRequest from stdin
// and writing a JSON HelperResponse to stdout.
func RunHelper(stdin io.Reader, stdout io.Writer) error {
	var hreq HelperRequest
	if err := json.NewDecoder(io.LimitReader(stdin, 16<<20)).Decode(&hreq); err != nil {
		return encodeHelperResp(stdout, HelperResponse{Error: fmt.Sprintf("decode fs helper request: %v", err)})
	}
	// Defense in depth: never execute multi-tenant filesystem operations as root.
	if hreq.Access.Profile == protocol.ProfileMultiTenantSystem && os.Geteuid() == 0 {
		return encodeHelperResp(stdout, HelperResponse{Error: "refusing multi-tenant fs helper execution as root (euid=0)"})
	}
	resp, err := ExecuteLocal(hreq.Access, hreq.Request)
	if err != nil {
		return encodeHelperResp(stdout, HelperResponse{Error: err.Error()})
	}
	return encodeHelperResp(stdout, HelperResponse{Response: resp})
}

func encodeHelperResp(w io.Writer, hr HelperResponse) error {
	return json.NewEncoder(w).Encode(hr)
}

func (h *Handler) executeViaHelper(access profile.AccessContext, req protocol.FSRequest) (protocol.FSResponse, error) {
	u, err := sys.LookupOSUser(access.OSUser)
	if err != nil {
		return protocol.FSResponse{}, fmt.Errorf("multi-tenant osUser %q lookup failed: %w", access.OSUser, err)
	}
	bin := h.HelperBin
	if bin == "" {
		bin, err = os.Executable()
		if err != nil {
			return protocol.FSResponse{}, fmt.Errorf("resolve helper executable: %w", err)
		}
	}
	payload, err := json.Marshal(HelperRequest{Access: access, Request: req})
	if err != nil {
		return protocol.FSResponse{}, err
	}
	cmd := exec.Command(bin, "_fs-helper", "fs")
	cmd.Stdin = bytes.NewReader(payload)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	cmd.Env = []string{
		"PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
		"HOME=" + u.HomeDir,
		"USER=" + u.Username,
		"LANG=en_US.UTF-8",
	}
	// Always set OS credentials when running as root or when target UID differs from current euid.
	if os.Geteuid() == 0 || uint32(os.Geteuid()) != u.UID {
		sys.ConfigureCommand(cmd, &u)
	} else {
		sys.ConfigureCommand(cmd, nil)
	}
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return protocol.FSResponse{}, fmt.Errorf("fs helper failed: %s (%w)", msg, err)
		}
		return protocol.FSResponse{}, fmt.Errorf("fs helper failed: %w", err)
	}
	var hresp HelperResponse
	if err := json.Unmarshal(stdout.Bytes(), &hresp); err != nil {
		return protocol.FSResponse{}, fmt.Errorf("decode fs helper response: %w", err)
	}
	if hresp.Error != "" {
		return protocol.FSResponse{}, errors.New(hresp.Error)
	}
	return hresp.Response, nil
}

// ExecuteLocal performs the profile-jailed filesystem operation in the current OS process
// using Go 1.24 os.OpenRoot for all restricted roots.
func ExecuteLocal(access profile.AccessContext, req protocol.FSRequest) (protocol.FSResponse, error) {
	rootDir, relPath, err := access.ResolveInRoot(req.Path)
	if err != nil {
		return protocol.FSResponse{}, err
	}
	displayPath := relPath
	if rootDir != "" {
		if relPath == "." {
			displayPath = rootDir
		} else {
			displayPath = filepath.Join(rootDir, relPath)
		}
	}

	switch req.Action {
	case "list":
		return opList(rootDir, relPath, displayPath, req.MaxEntries)
	case "stat":
		return opStat(rootDir, relPath, displayPath)
	case "read":
		return opRead(access, displayPath, req)
	case "write":
		return opWrite(rootDir, relPath, displayPath, req.Content)
	case "edit":
		return opEdit(access, rootDir, relPath, displayPath, req.OldText, req.NewText, req.ReplaceAll)
	case "glob":
		return opGlob(access, rootDir, relPath, displayPath, req.Pattern, req.MaxEntries)
	case "search":
		return opSearch(access, rootDir, relPath, displayPath, req.Query, req.MaxEntries)
	case "mkdir":
		if err := opMkdir(rootDir, relPath); err != nil {
			return protocol.FSResponse{}, err
		}
		return protocol.FSResponse{Path: displayPath}, nil
	case "delete":
		if err := opDelete(rootDir, relPath); err != nil {
			return protocol.FSResponse{}, err
		}
		return protocol.FSResponse{Path: displayPath}, nil
	default:
		return protocol.FSResponse{}, fmt.Errorf("unknown fs action: %q", req.Action)
	}
}

func opList(rootDir, relPath, displayPath string, maxEntries int) (protocol.FSResponse, error) {
	if maxEntries <= 0 || maxEntries > 5000 {
		maxEntries = defaultMaxList
	}
	var items []os.DirEntry
	if rootDir != "" {
		r, err := os.OpenRoot(rootDir)
		if err != nil {
			return protocol.FSResponse{}, err
		}
		defer r.Close()
		linfo, err := r.Lstat(relPath)
		if err != nil {
			return protocol.FSResponse{}, err
		}
		if linfo.Mode()&os.ModeSymlink != 0 {
			return protocol.FSResponse{}, errors.New("refusing to list symlink")
		}
		if !linfo.IsDir() {
			return protocol.FSResponse{}, errors.New("target is not a directory")
		}
		f, err := r.Open(relPath)
		if err != nil {
			return protocol.FSResponse{}, err
		}
		items, err = f.ReadDir(-1)
		f.Close()
		if err != nil {
			return protocol.FSResponse{}, err
		}
		sort.Slice(items, func(i, j int) bool { return items[i].Name() < items[j].Name() })
	} else {
		var err error
		items, err = os.ReadDir(relPath)
		if err != nil {
			return protocol.FSResponse{}, err
		}
	}

	entries := make([]protocol.FSEntry, 0, min(len(items), maxEntries))
	truncated := false
	for i, item := range items {
		if i >= maxEntries {
			truncated = true
			break
		}
		info, err := item.Info()
		if err != nil {
			continue
		}
		entries = append(entries, toFSEntry(filepath.Join(displayPath, item.Name()), info))
	}
	return protocol.FSResponse{Path: displayPath, Entries: entries, Truncated: truncated}, nil
}

func opStat(rootDir, relPath, displayPath string) (protocol.FSResponse, error) {
	var (
		info os.FileInfo
		err  error
	)
	if rootDir != "" {
		r, openErr := os.OpenRoot(rootDir)
		if openErr != nil {
			return protocol.FSResponse{}, openErr
		}
		defer r.Close()
		info, err = r.Lstat(relPath)
	} else {
		info, err = os.Lstat(relPath)
	}
	if err != nil {
		return protocol.FSResponse{}, err
	}
	e := toFSEntry(displayPath, info)
	return protocol.FSResponse{Path: displayPath, Entry: &e, Bytes: info.Size()}, nil
}

func opRead(access profile.AccessContext, target string, req protocol.FSRequest) (protocol.FSResponse, error) {
	f, info, _, err := access.OpenRegularNoFollow(target, os.O_RDONLY, false)
	if err != nil {
		return protocol.FSResponse{}, err
	}
	defer f.Close()

	if req.StartLine > 0 || req.EndLine > 0 {
		scanner := bufio.NewScanner(f)
		scanner.Buffer(make([]byte, 0, 64*1024), 2*1024*1024)
		var out strings.Builder
		lineNo := 0
		truncated := false
		for scanner.Scan() {
			lineNo++
			if req.StartLine > 0 && lineNo < req.StartLine {
				continue
			}
			if req.EndLine > 0 && lineNo > req.EndLine {
				continue
			}
			if out.Len()+len(scanner.Bytes())+1 > maxReadBytes {
				truncated = true
				break
			}
			if out.Len() > 0 {
				out.WriteByte('\n')
			}
			out.Write(scanner.Bytes())
		}
		if err := scanner.Err(); err != nil {
			return protocol.FSResponse{}, err
		}
		text := out.String()
		return protocol.FSResponse{
			Path:       target,
			Content:    text,
			TotalLines: lineNo,
			Bytes:      int64(len(text)),
			Truncated:  truncated,
		}, nil
	}

	limit := req.Length
	if limit <= 0 || limit > maxReadBytes {
		limit = maxReadBytes
	}
	if req.Offset > 0 {
		if _, err := f.Seek(req.Offset, io.SeekStart); err != nil {
			return protocol.FSResponse{}, err
		}
	}
	buf, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return protocol.FSResponse{}, err
	}
	truncated := int64(len(buf)) > limit
	if truncated {
		buf = buf[:limit]
	}
	return protocol.FSResponse{
		Path:      target,
		Content:   string(buf),
		Bytes:     int64(len(buf)),
		Truncated: truncated || (info.Size() > req.Offset+int64(len(buf))),
	}, nil
}

func opWrite(rootDir, relPath, displayPath, content string) (protocol.FSResponse, error) {
	data := []byte(content)
	if rootDir != "" {
		r, err := os.OpenRoot(rootDir)
		if err != nil {
			return protocol.FSResponse{}, err
		}
		defer r.Close()
		digest, n, err := profile.WriteStreamAtomicInRoot(r, rootDir, relPath, bytes.NewReader(data), 0644)
		if err != nil {
			return protocol.FSResponse{}, err
		}
		return protocol.FSResponse{
			Path:   displayPath,
			Bytes:  n,
			SHA256: digest,
		}, nil
	}

	// Unrestricted full-user profile: still refuse overwriting symlinks.
	if info, err := os.Lstat(relPath); err == nil && info.Mode()&os.ModeSymlink != 0 {
		return protocol.FSResponse{}, errors.New("refusing to write through symlink")
	}
	if err := os.MkdirAll(filepath.Dir(relPath), 0755); err != nil {
		return protocol.FSResponse{}, err
	}
	if err := identity.AtomicWriteFile(relPath, data, 0644); err != nil {
		return protocol.FSResponse{}, err
	}
	sum := sha256.Sum256(data)
	return protocol.FSResponse{
		Path:   displayPath,
		Bytes:  int64(len(data)),
		SHA256: hex.EncodeToString(sum[:]),
	}, nil
}

func opEdit(access profile.AccessContext, rootDir, relPath, displayPath, oldText, newText string, replaceAll bool) (protocol.FSResponse, error) {
	if oldText == "" {
		return protocol.FSResponse{}, errors.New("oldText is required for edit")
	}
	f, _, _, err := access.OpenRegularNoFollow(displayPath, os.O_RDONLY, false)
	if err != nil {
		return protocol.FSResponse{}, err
	}
	origBytes, err := io.ReadAll(io.LimitReader(f, maxReadBytes+1))
	f.Close()
	if err != nil {
		return protocol.FSResponse{}, err
	}
	if len(origBytes) > maxReadBytes {
		return protocol.FSResponse{}, errors.New("file exceeds inline edit limit (2 MiB)")
	}
	orig := string(origBytes)
	count := strings.Count(orig, oldText)
	if count == 0 {
		return protocol.FSResponse{}, errors.New("oldText not found in file")
	}
	if count > 1 && !replaceAll {
		return protocol.FSResponse{}, fmt.Errorf("oldText matched %d times; set replaceAll or provide more context", count)
	}
	var updated string
	if replaceAll {
		updated = strings.ReplaceAll(orig, oldText, newText)
	} else {
		updated = strings.Replace(orig, oldText, newText, 1)
	}
	return opWrite(rootDir, relPath, displayPath, updated)
}

func opMkdir(rootDir, relPath string) error {
	if rootDir != "" {
		r, err := os.OpenRoot(rootDir)
		if err != nil {
			return err
		}
		defer r.Close()
		return profile.MkdirAllInRoot(r, relPath, 0755)
	}
	return os.MkdirAll(relPath, 0755)
}

func opDelete(rootDir, relPath string) error {
	if rootDir != "" {
		cleanRel := filepath.Clean(relPath)
		if cleanRel == "." || cleanRel == "" {
			return errors.New("refusing to delete granted root directory")
		}
		r, err := os.OpenRoot(rootDir)
		if err != nil {
			return err
		}
		defer r.Close()
		return r.Remove(cleanRel)
	}
	return os.Remove(relPath)
}

func opGlob(access profile.AccessContext, rootDir, relPath, displayPath, pattern string, maxEntries int) (protocol.FSResponse, error) {
	if pattern == "" {
		return protocol.FSResponse{}, errors.New("pattern is required for glob")
	}
	if maxEntries <= 0 || maxEntries > 2000 {
		maxEntries = defaultMaxList
	}
	var entries []protocol.FSEntry
	truncated := false

	if rootDir != "" {
		r, err := os.OpenRoot(rootDir)
		if err != nil {
			return protocol.FSResponse{}, err
		}
		defer r.Close()
		start := toFSPath(relPath)
		err = fs.WalkDir(r.FS(), start, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.Type()&fs.ModeSymlink != 0 {
				return nil
			}
			if d.IsDir() && (d.Name() == ".git" || d.Name() == "node_modules") {
				return fs.SkipDir
			}
			if p == start {
				return nil
			}
			subRel := strings.TrimPrefix(p, start+"/")
			if start == "." {
				subRel = p
			}
			matched, _ := filepath.Match(pattern, d.Name())
			if !matched {
				matched, _ = filepath.Match(pattern, filepath.FromSlash(subRel))
			}
			if matched {
				if len(entries) >= maxEntries {
					truncated = true
					return fs.SkipAll
				}
				if info, err := d.Info(); err == nil {
					full := filepath.Join(rootDir, filepath.FromSlash(p))
					entries = append(entries, toFSEntry(full, info))
				}
			}
			return nil
		})
		if err != nil {
			return protocol.FSResponse{}, err
		}
	} else {
		err := filepath.WalkDir(displayPath, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.Type()&fs.ModeSymlink != 0 {
				return nil
			}
			if d.IsDir() && (d.Name() == ".git" || d.Name() == "node_modules") {
				return filepath.SkipDir
			}
			rel, err := filepath.Rel(displayPath, p)
			if err != nil || rel == "." {
				return nil
			}
			matched, _ := filepath.Match(pattern, d.Name())
			if !matched {
				matched, _ = filepath.Match(pattern, rel)
			}
			if matched {
				if len(entries) >= maxEntries {
					truncated = true
					return fs.SkipAll
				}
				if info, err := d.Info(); err == nil {
					entries = append(entries, toFSEntry(p, info))
				}
			}
			return nil
		})
		if err != nil {
			return protocol.FSResponse{}, err
		}
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Path < entries[j].Path })
	return protocol.FSResponse{Path: displayPath, Entries: entries, Truncated: truncated}, nil
}

func opSearch(access profile.AccessContext, rootDir, relPath, displayPath, query string, maxEntries int) (protocol.FSResponse, error) {
	if query == "" {
		return protocol.FSResponse{}, errors.New("query is required for search")
	}
	if maxEntries <= 0 || maxEntries > maxSearchHits {
		maxEntries = maxSearchHits
	}
	lowerQ := strings.ToLower(query)
	var hits []protocol.FSSearchHit
	filesScanned := 0
	truncated := false

	scanFile := func(f *os.File, fullPath string) error {
		defer f.Close()
		scanner := bufio.NewScanner(f)
		scanner.Buffer(make([]byte, 0, 32*1024), 512*1024)
		lineNo := 0
		for scanner.Scan() {
			lineNo++
			line := scanner.Text()
			if strings.Contains(strings.ToLower(line), lowerQ) {
				if len(line) > 300 {
					line = line[:300] + "..."
				}
				hits = append(hits, protocol.FSSearchHit{Path: fullPath, Line: lineNo, Text: line})
				if len(hits) >= maxEntries {
					truncated = true
					return fs.SkipAll
				}
			}
		}
		return nil
	}

	if rootDir != "" {
		r, err := os.OpenRoot(rootDir)
		if err != nil {
			return protocol.FSResponse{}, err
		}
		defer r.Close()
		start := toFSPath(relPath)
		err = fs.WalkDir(r.FS(), start, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.Type()&fs.ModeSymlink != 0 {
				return nil
			}
			if d.IsDir() {
				if d.Name() == ".git" || d.Name() == "node_modules" || d.Name() == ".next" {
					return fs.SkipDir
				}
				return nil
			}
			if !d.Type().IsRegular() {
				return nil
			}
			filesScanned++
			if filesScanned > maxSearchFiles {
				truncated = true
				return fs.SkipAll
			}
			entryRel := filepath.FromSlash(p)
			f, err := r.OpenFile(entryRel, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
			if err != nil {
				return nil
			}
			info, err := f.Stat()
			if err != nil || !info.Mode().IsRegular() || info.Size() > maxReadBytes {
				f.Close()
				return nil
			}
			return scanFile(f, filepath.Join(rootDir, entryRel))
		})
		if err != nil {
			return protocol.FSResponse{}, err
		}
	} else {
		err := filepath.WalkDir(displayPath, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.Type()&fs.ModeSymlink != 0 {
				return nil
			}
			if d.IsDir() {
				if d.Name() == ".git" || d.Name() == "node_modules" || d.Name() == ".next" {
					return filepath.SkipDir
				}
				return nil
			}
			if !d.Type().IsRegular() {
				return nil
			}
			filesScanned++
			if filesScanned > maxSearchFiles {
				truncated = true
				return fs.SkipAll
			}
			f, info, _, err := access.OpenRegularNoFollow(p, os.O_RDONLY, false)
			if err != nil {
				return nil
			}
			if info.Size() > maxReadBytes {
				f.Close()
				return nil
			}
			return scanFile(f, p)
		})
		if err != nil {
			return protocol.FSResponse{}, err
		}
	}
	return protocol.FSResponse{Path: displayPath, Matches: hits, Truncated: truncated}, nil
}

func toFSPath(rel string) string {
	clean := filepath.ToSlash(filepath.Clean(rel))
	clean = path.Clean(clean)
	if clean == "" || clean == "/" {
		return "."
	}
	return strings.TrimPrefix(clean, "/")
}

func toFSEntry(fullPath string, info os.FileInfo) protocol.FSEntry {
	return protocol.FSEntry{
		Name:    info.Name(),
		Path:    fullPath,
		IsDir:   info.IsDir(),
		Size:    info.Size(),
		Mode:    info.Mode().String(),
		ModTime: info.ModTime().Unix(),
		FileID:  profile.FileID(info),
	}
}
