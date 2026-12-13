// Package fsops implements profile-enforced remote filesystem operations
// (list, stat, read, write, edit, glob, search, mkdir, delete) with audit logging.
package fsops

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/audit"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/profile"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

const (
	maxReadBytes     = 2 * 1024 * 1024 // 2 MiB inline read cap
	maxSearchFiles   = 5000
	maxSearchHits    = 200
	defaultMaxList   = 500
)

// Handler executes audited, profile-scoped filesystem requests.
type Handler struct {
	auditLog *audit.Logger
}

// New creates a new filesystem operations handler.
func New(aud *audit.Logger) *Handler {
	return &Handler{auditLog: aud}
}

// Execute validates capabilities and profile boundaries, logs the audit record, and runs req.
func (h *Handler) Execute(access profile.AccessContext, req protocol.FSRequest) (protocol.FSResponse, error) {
	isWrite := req.Action == "write" || req.Action == "edit" || req.Action == "mkdir" || req.Action == "delete"
	neededCap := protocol.CapFSRead
	if isWrite {
		neededCap = protocol.CapFSWrite
	}
	if err := access.RequireCapability(neededCap); err != nil {
		return protocol.FSResponse{}, err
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
			Path:        req.Path,
		})
		return protocol.FSResponse{}, err
	}

	var resp protocol.FSResponse
	switch req.Action {
	case "list":
		resp, err = h.list(resolved, req.MaxEntries)
	case "stat":
		resp, err = h.stat(resolved)
	case "read":
		resp, err = h.read(access, resolved, req)
	case "write":
		resp, err = h.write(access, resolved, req.Content)
	case "edit":
		resp, err = h.edit(access, resolved, req.OldText, req.NewText, req.ReplaceAll)
	case "glob":
		resp, err = h.glob(access, resolved, req.Pattern, req.MaxEntries)
	case "search":
		resp, err = h.search(access, resolved, req.Query, req.MaxEntries)
	case "mkdir":
		if err = os.MkdirAll(resolved, 0755); err == nil {
			resp = protocol.FSResponse{Path: resolved}
		}
	case "delete":
		if err = os.Remove(resolved); err == nil {
			resp = protocol.FSResponse{Path: resolved}
		}
	default:
		return protocol.FSResponse{}, fmt.Errorf("unknown fs action: %q", req.Action)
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
		Path:        resolved,
		Bytes:       resp.Bytes,
		SHA256:      resp.SHA256,
	}); audErr != nil && err == nil {
		return protocol.FSResponse{}, fmt.Errorf("audit witness error: %w", audErr)
	}
	return resp, err
}

func (h *Handler) list(dir string, maxEntries int) (protocol.FSResponse, error) {
	if maxEntries <= 0 || maxEntries > 5000 {
		maxEntries = defaultMaxList
	}
	items, err := os.ReadDir(dir)
	if err != nil {
		return protocol.FSResponse{}, err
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
		entries = append(entries, toFSEntry(filepath.Join(dir, item.Name()), info))
	}
	return protocol.FSResponse{Path: dir, Entries: entries, Truncated: truncated}, nil
}

func (h *Handler) stat(target string) (protocol.FSResponse, error) {
	info, err := os.Lstat(target)
	if err != nil {
		return protocol.FSResponse{}, err
	}
	e := toFSEntry(target, info)
	return protocol.FSResponse{Path: target, Entry: &e, Bytes: info.Size()}, nil
}

func (h *Handler) read(access profile.AccessContext, target string, req protocol.FSRequest) (protocol.FSResponse, error) {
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

func (h *Handler) write(access profile.AccessContext, target, content string) (protocol.FSResponse, error) {
	if err := access.CheckPath(filepath.Dir(target)); err != nil {
		return protocol.FSResponse{}, err
	}
	if err := os.MkdirAll(filepath.Dir(target), 0755); err != nil {
		return protocol.FSResponse{}, err
	}
	data := []byte(content)
	if err := identity.AtomicWriteFile(target, data, 0644); err != nil {
		return protocol.FSResponse{}, err
	}
	sum := sha256.Sum256(data)
	return protocol.FSResponse{
		Path:   target,
		Bytes:  int64(len(data)),
		SHA256: hex.EncodeToString(sum[:]),
	}, nil
}

func (h *Handler) edit(access profile.AccessContext, target, oldText, newText string, replaceAll bool) (protocol.FSResponse, error) {
	if oldText == "" {
		return protocol.FSResponse{}, errors.New("oldText is required for edit")
	}
	f, _, _, err := access.OpenRegularNoFollow(target, os.O_RDONLY, false)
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
	return h.write(access, target, updated)
}

func (h *Handler) glob(access profile.AccessContext, baseDir, pattern string, maxEntries int) (protocol.FSResponse, error) {
	if pattern == "" {
		return protocol.FSResponse{}, errors.New("pattern is required for glob")
	}
	if maxEntries <= 0 || maxEntries > 2000 {
		maxEntries = defaultMaxList
	}
	var entries []protocol.FSEntry
	truncated := false
	err := filepath.WalkDir(baseDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() && (d.Name() == ".git" || d.Name() == "node_modules") {
			return filepath.SkipDir
		}
		if access.CheckPath(path) != nil {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		rel, err := filepath.Rel(baseDir, path)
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
				entries = append(entries, toFSEntry(path, info))
			}
		}
		return nil
	})
	if err != nil {
		return protocol.FSResponse{}, err
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Path < entries[j].Path })
	return protocol.FSResponse{Path: baseDir, Entries: entries, Truncated: truncated}, nil
}

func (h *Handler) search(access profile.AccessContext, baseDir, query string, maxEntries int) (protocol.FSResponse, error) {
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

	err := filepath.WalkDir(baseDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if d.Name() == ".git" || d.Name() == "node_modules" || d.Name() == ".next" {
				return filepath.SkipDir
			}
			return nil
		}
		if !d.Type().IsRegular() || access.CheckPath(path) != nil {
			return nil
		}
		filesScanned++
		if filesScanned > maxSearchFiles {
			truncated = true
			return fs.SkipAll
		}
		info, err := d.Info()
		if err != nil || info.Size() > maxReadBytes {
			return nil
		}
		f, err := os.Open(path)
		if err != nil {
			return nil
		}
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
				hits = append(hits, protocol.FSSearchHit{Path: path, Line: lineNo, Text: line})
				if len(hits) >= maxEntries {
					truncated = true
					f.Close()
					return fs.SkipAll
				}
			}
		}
		f.Close()
		return nil
	})
	if err != nil {
		return protocol.FSResponse{}, err
	}
	return protocol.FSResponse{Path: baseDir, Matches: hits, Truncated: truncated}, nil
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
