// Package transfer implements resumable, SHA-256 verified, 4 MiB chunked multi-GB
// transfers with Go 1.24 os.OpenRoot jails, open-time dev:ino verification,
// privilege-dropped multi-tenant I/O, and crash-safe atomic publication.
package transfer

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/audit"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/profile"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/sys"
)

const defaultSessionTTL = 24 * time.Hour

type session struct {
	mu            sync.Mutex
	status        protocol.TransferStatus
	tenant        string
	hostID        string
	partialPath   string
	targetPath    string
	expectedHash  string
	overwrite     bool
	attribution   protocol.Attribution
	pullCompleted bool
	lastAccess    time.Time
}

// Manager coordinates active resumable push and pull transfer sessions.
type Manager struct {
	stageDir   string
	auditLog   *audit.Logger
	HelperBin  string        // optional override for testing; defaults to os.Executable()
	SessionTTL time.Duration // optional override for testing; defaults to 24h

	mu       sync.Mutex
	sessions map[string]*session
	now      func() time.Time
}

// PullStatRequest is the JSON stdin payload for `vorteo-node _fs-helper transfer-pull-stat`.
type PullStatRequest struct {
	Access profile.AccessContext `json:"access"`
	Path   string                `json:"path"`
}

// PullStatResponse is the JSON stdout payload for `vorteo-node _fs-helper transfer-pull-stat`.
type PullStatResponse struct {
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
	FileID string `json:"fileId"`
	Error  string `json:"error,omitempty"`
}

// PullChunkRequest is the JSON stdin payload for `vorteo-node _fs-helper transfer-pull-chunk`.
type PullChunkRequest struct {
	Access         profile.AccessContext `json:"access"`
	Path           string                `json:"path"`
	ExpectedFileID string                `json:"expectedFileId"`
	Offset         int64                 `json:"offset"`
	Length         int64                 `json:"length"`
}

// PushPublishRequest is the JSON header line sent on stdin to `vorteo-node _fs-helper transfer-push-publish`,
// followed immediately by the raw file bytes to publish.
type PushPublishRequest struct {
	Access         profile.AccessContext `json:"access"`
	TargetPath     string                `json:"targetPath"`
	ExpectedSHA256 string                `json:"expectedSha256"`
	ExpectedSize   int64                 `json:"expectedSize"`
	Overwrite      bool                  `json:"overwrite"`
}

// PushPublishResponse is the JSON stdout payload for `vorteo-node _fs-helper transfer-push-publish`.
type PushPublishResponse struct {
	SHA256         string `json:"sha256"`
	Size           int64  `json:"size"`
	AlreadyMatched bool   `json:"alreadyMatched,omitempty"`
	Error          string `json:"error,omitempty"`
}

// New creates a transfer manager storing staging partials in stageDir.
func New(stageDir string, aud *audit.Logger) (*Manager, error) {
	if err := os.MkdirAll(stageDir, 0700); err != nil {
		return nil, err
	}
	return &Manager{
		stageDir:   stageDir,
		auditLog:   aud,
		SessionTTL: defaultSessionTTL,
		sessions:   make(map[string]*session),
		now:        time.Now,
	}, nil
}

// SetClock overrides the clock for deterministic TTL eviction tests.
func (m *Manager) SetClock(fn func() time.Time) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.now = fn
}

func (m *Manager) partialPathFor(tenant, transferID string) string {
	sum := sha256.Sum256([]byte(tenant))
	return filepath.Join(m.stageDir, fmt.Sprintf("%x_%s.part", sum[:16], transferID))
}

func (m *Manager) evictStaleLocked(now time.Time) {
	ttl := m.SessionTTL
	if ttl <= 0 {
		ttl = defaultSessionTTL
	}
	for id, sess := range m.sessions {
		sess.mu.Lock()
		expired := now.Sub(sess.lastAccess) > ttl
		partial := sess.partialPath
		state := sess.status.State
		sess.mu.Unlock()
		if expired {
			delete(m.sessions, id)
			if state != "completed" && partial != "" {
				_ = os.Remove(partial)
			}
		}
	}
}

// Init creates or resumes a transfer session after checking profile boundaries.
func (m *Manager) Init(access profile.AccessContext, req protocol.TransferInitRequest) (protocol.TransferStatus, error) {
	if err := access.RequireCapability(protocol.CapTransfer); err != nil {
		return protocol.TransferStatus{}, err
	}
	if req.Direction != "push" && req.Direction != "pull" {
		return protocol.TransferStatus{}, fmt.Errorf("invalid transfer direction %q", req.Direction)
	}
	resolved, err := access.ResolvePath(req.Path)
	if err != nil {
		return protocol.TransferStatus{}, err
	}
	if _, _, err := access.ResolveInRoot(resolved); err != nil {
		return protocol.TransferStatus{}, err
	}

	now := m.currentTime()
	m.mu.Lock()
	m.evictStaleLocked(now)
	if req.TransferID != "" {
		if existing, ok := m.sessions[req.TransferID]; ok {
			if existing.tenant != access.Peer.Tenant {
				m.mu.Unlock()
				return protocol.TransferStatus{}, errors.New("transfer belongs to another tenant")
			}
			existing.mu.Lock()
			existing.lastAccess = now
			st := existing.status
			existing.mu.Unlock()
			m.mu.Unlock()
			return st, nil
		}
	}
	m.mu.Unlock()

	transferID := req.TransferID
	if transferID == "" {
		id, err := identity.RandomHex(8)
		if err != nil {
			return protocol.TransferStatus{}, err
		}
		transferID = "xfer_" + id
	} else if !protocol.NameRE.MatchString(transferID) {
		return protocol.TransferStatus{}, errors.New("invalid transferId")
	}

	sess := &session{
		tenant:       access.Peer.Tenant,
		hostID:       access.Peer.HostID,
		targetPath:   resolved,
		expectedHash: req.ExpectedSHA256,
		overwrite:    req.Overwrite,
		attribution:  req.Attribution,
		lastAccess:   now,
		status: protocol.TransferStatus{
			TransferID: transferID,
			Direction:  req.Direction,
			Path:       resolved,
			State:      "active",
		},
	}

	if req.Direction == "pull" {
		var (
			size   int64
			digest string
			fid    string
		)
		if access.Profile == protocol.ProfileMultiTenantSystem {
			size, digest, fid, err = m.pullStatViaHelper(access, resolved)
		} else {
			size, digest, fid, err = pullStatLocal(access, resolved)
		}
		if err != nil {
			return protocol.TransferStatus{}, err
		}
		sess.status.TotalBytes = size
		sess.status.SHA256 = digest
		sess.status.FileID = fid
	} else {
		if req.TotalBytes < 0 || req.TotalBytes > protocol.MaxTransferBytes {
			return protocol.TransferStatus{}, errors.New("invalid totalBytes")
		}
		if req.ExpectedSHA256 != "" && !protocol.DigestRE.MatchString(req.ExpectedSHA256) {
			return protocol.TransferStatus{}, errors.New("expectedSha256 must be 64 lowercase hex chars")
		}
		partial := m.partialPathFor(access.Peer.Tenant, transferID)
		if info, err := os.Stat(partial); err == nil {
			sess.status.ReceivedBytes = info.Size()
		}
		sess.partialPath = partial
		sess.status.TotalBytes = req.TotalBytes
	}

	if _, err := m.auditLog.Append(audit.Event{
		Action:      "transfer.init",
		Decision:    "allowed",
		HostID:      access.Peer.HostID,
		Tenant:      access.Peer.Tenant,
		WorkspaceID: req.Attribution.WorkspaceID,
		AgentID:     req.Attribution.AgentID,
		ThreadID:    req.Attribution.ThreadID,
		RequestID:   req.Attribution.RequestID,
		TransferID:  transferID,
		Path:        resolved,
		FileID:      sess.status.FileID,
		Bytes:       sess.status.TotalBytes,
		SHA256:      sess.status.SHA256,
		Metadata:    map[string]string{"direction": req.Direction},
	}); err != nil {
		return protocol.TransferStatus{}, fmt.Errorf("audit refused transfer init: %w", err)
	}

	// Re-check m.sessions under m.mu to prevent concurrent Init TOCTOU overwrite.
	m.mu.Lock()
	m.evictStaleLocked(m.now())
	if existing, ok := m.sessions[transferID]; ok {
		m.mu.Unlock()
		if existing.tenant != access.Peer.Tenant {
			return protocol.TransferStatus{}, errors.New("transfer belongs to another tenant")
		}
		existing.mu.Lock()
		existing.lastAccess = m.currentTime()
		st := existing.status
		existing.mu.Unlock()
		return st, nil
	}
	m.sessions[transferID] = sess
	m.mu.Unlock()
	return sess.status, nil
}

// WriteChunk validates and buffers a chunk before writing at offset into a push transfer's staging file.
func (m *Manager) WriteChunk(tenant, transferID string, offset int64, body io.Reader) (protocol.TransferStatus, error) {
	sess, err := m.lookup(tenant, transferID)
	if err != nil {
		return protocol.TransferStatus{}, err
	}
	sess.mu.Lock()
	defer sess.mu.Unlock()
	sess.lastAccess = m.currentTime()
	if sess.status.Direction != "push" || sess.status.State != "active" {
		return protocol.TransferStatus{}, errors.New("transfer not accepting push chunks")
	}
	if offset < 0 || offset > sess.status.ReceivedBytes {
		return protocol.TransferStatus{}, fmt.Errorf("invalid chunk offset %d (expected <= %d)", offset, sess.status.ReceivedBytes)
	}

	// Buffer up to DefaultChunkBytes+1 BEFORE touching disk so oversized chunks never corrupt partials.
	buf, err := io.ReadAll(io.LimitReader(body, protocol.DefaultChunkBytes+1))
	if err != nil {
		return protocol.TransferStatus{}, err
	}
	n := int64(len(buf))
	if n > protocol.DefaultChunkBytes {
		return protocol.TransferStatus{}, errors.New("chunk exceeds 4 MiB maximum")
	}
	if offset > protocol.MaxTransferBytes || n > protocol.MaxTransferBytes-offset {
		return protocol.TransferStatus{}, errors.New("chunk exceeds maximum transfer size limit")
	}
	end := offset + n
	if sess.status.TotalBytes > 0 && end > sess.status.TotalBytes {
		return protocol.TransferStatus{}, errors.New("chunk exceeds declared totalBytes")
	}

	f, err := os.OpenFile(sess.partialPath, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return protocol.TransferStatus{}, err
	}
	defer f.Close()
	if _, err := f.WriteAt(buf, offset); err != nil {
		return protocol.TransferStatus{}, err
	}
	if end > sess.status.ReceivedBytes {
		sess.status.ReceivedBytes = end
	}
	return sess.status, nil
}

// CompletePush verifies exact byte length + SHA-256, appends audit intent before mutating,
// and atomically publishes the destination file (via privilege-dropped helper in multi-tenant-system).
// If called on an active pull transfer, it cleanly records pull completion.
func (m *Manager) CompletePush(access profile.AccessContext, transferID string) (protocol.TransferStatus, error) {
	sess, err := m.lookup(access.Peer.Tenant, transferID)
	if err != nil {
		return protocol.TransferStatus{}, err
	}
	sess.mu.Lock()
	defer sess.mu.Unlock()
	sess.lastAccess = m.currentTime()
	if sess.status.State == "completed" {
		return sess.status, nil
	}
	if sess.status.Direction == "pull" {
		sess.status.State = "completed"
		if !sess.pullCompleted {
			sess.pullCompleted = true
			if _, audErr := m.auditLog.Append(audit.Event{
				Action:      "transfer.complete",
				Decision:    "allowed",
				HostID:      sess.hostID,
				Tenant:      sess.tenant,
				WorkspaceID: sess.attribution.WorkspaceID,
				AgentID:     sess.attribution.AgentID,
				ThreadID:    sess.attribution.ThreadID,
				RequestID:   sess.attribution.RequestID,
				TransferID:  transferID,
				Path:        sess.targetPath,
				FileID:      sess.status.FileID,
				Bytes:       sess.status.TotalBytes,
				SHA256:      sess.status.SHA256,
				Metadata:    map[string]string{"direction": "pull"},
			}); audErr != nil {
				return protocol.TransferStatus{}, fmt.Errorf("audit witness error: %w", audErr)
			}
		}
		return sess.status, nil
	}
	if sess.status.Direction != "push" {
		return protocol.TransferStatus{}, errors.New("not a push transfer")
	}

	f, err := os.Open(sess.partialPath)
	if err != nil {
		return protocol.TransferStatus{}, err
	}
	digest, size, err := hashFile(f)
	f.Close()
	if err != nil {
		return protocol.TransferStatus{}, err
	}
	if size > protocol.MaxTransferBytes {
		return protocol.TransferStatus{}, errors.New("upload exceeds transfer size limit")
	}
	if sess.status.TotalBytes > 0 && size != sess.status.TotalBytes {
		return protocol.TransferStatus{}, fmt.Errorf("incomplete upload: got %d of %d bytes", size, sess.status.TotalBytes)
	}
	if sess.expectedHash != "" && digest != sess.expectedHash {
		return protocol.TransferStatus{}, fmt.Errorf("SHA-256 mismatch: got %s expected %s", digest, sess.expectedHash)
	}

	// Log-before-mutate: record signed audit intent BEFORE publishing to the destination path.
	if _, err := m.auditLog.Append(audit.Event{
		Action:      "transfer.complete",
		Decision:    "intent",
		HostID:      sess.hostID,
		Tenant:      sess.tenant,
		WorkspaceID: sess.attribution.WorkspaceID,
		AgentID:     sess.attribution.AgentID,
		ThreadID:    sess.attribution.ThreadID,
		RequestID:   sess.attribution.RequestID,
		TransferID:  transferID,
		Path:        sess.targetPath,
		Bytes:       size,
		SHA256:      digest,
		Metadata:    map[string]string{"direction": "push"},
	}); err != nil {
		return protocol.TransferStatus{}, fmt.Errorf("audit refused transfer complete: %w", err)
	}

	var pubErr error
	if access.Profile == protocol.ProfileMultiTenantSystem {
		_, pubErr = m.pushPublishViaHelper(access, sess.partialPath, sess.targetPath, digest, size, sess.overwrite)
	} else {
		_, pubErr = publishLocalFromFile(access, sess.partialPath, sess.targetPath, digest, size, sess.overwrite)
	}
	if pubErr != nil {
		_, _ = m.auditLog.Append(audit.Event{
			Action:      "transfer.complete",
			Decision:    "error",
			Reason:      pubErr.Error(),
			HostID:      sess.hostID,
			Tenant:      sess.tenant,
			WorkspaceID: sess.attribution.WorkspaceID,
			AgentID:     sess.attribution.AgentID,
			ThreadID:    sess.attribution.ThreadID,
			RequestID:   sess.attribution.RequestID,
			TransferID:  transferID,
			Path:        sess.targetPath,
			Bytes:       size,
			SHA256:      digest,
			Metadata:    map[string]string{"direction": "push"},
		})
		return protocol.TransferStatus{}, pubErr
	}
	_ = os.Remove(sess.partialPath)
	sess.status.SHA256 = digest
	sess.status.TotalBytes = size
	sess.status.ReceivedBytes = size
	sess.status.State = "completed"

	if _, err := m.auditLog.Append(audit.Event{
		Action:      "transfer.complete",
		Decision:    "allowed",
		HostID:      sess.hostID,
		Tenant:      sess.tenant,
		WorkspaceID: sess.attribution.WorkspaceID,
		AgentID:     sess.attribution.AgentID,
		ThreadID:    sess.attribution.ThreadID,
		RequestID:   sess.attribution.RequestID,
		TransferID:  transferID,
		Path:        sess.targetPath,
		Bytes:       size,
		SHA256:      digest,
		Metadata:    map[string]string{"direction": "push"},
	}); err != nil {
		return protocol.TransferStatus{}, fmt.Errorf("audit witness error: %w", err)
	}
	return sess.status, nil
}

// ReadChunk streams up to 4 MiB starting at offset for a pull transfer, re-checking file identity.
// Logs transfer.complete once the final byte of the pull transfer is served.
func (m *Manager) ReadChunk(access profile.AccessContext, transferID string, offset, length int64, dst io.Writer) (int64, error) {
	sess, err := m.lookup(access.Peer.Tenant, transferID)
	if err != nil {
		return 0, err
	}
	sess.mu.Lock()
	sess.lastAccess = m.currentTime()
	if sess.status.Direction != "pull" {
		sess.mu.Unlock()
		return 0, errors.New("not a pull transfer")
	}
	target := sess.targetPath
	expectedFID := sess.status.FileID
	total := sess.status.TotalBytes
	sess.mu.Unlock()

	if offset < 0 || offset > total {
		return 0, errors.New("offset out of range")
	}
	if length <= 0 || length > protocol.DefaultChunkBytes {
		length = protocol.DefaultChunkBytes
	}
	toRead := min(length, total-offset)

	var n int64
	if access.Profile == protocol.ProfileMultiTenantSystem {
		n, err = m.pullChunkViaHelper(access, target, expectedFID, offset, toRead, dst)
	} else {
		n, err = pullChunkLocal(access, target, expectedFID, offset, toRead, dst)
	}
	if err != nil {
		return n, err
	}

	if offset+n >= total {
		sess.mu.Lock()
		shouldAudit := !sess.pullCompleted
		if shouldAudit {
			sess.pullCompleted = true
			sess.status.State = "completed"
			sess.status.ReceivedBytes = total
		}
		hostID := sess.hostID
		tenant := sess.tenant
		attr := sess.attribution
		fid := sess.status.FileID
		digest := sess.status.SHA256
		sess.mu.Unlock()

		if shouldAudit {
			_, _ = m.auditLog.Append(audit.Event{
				Action:      "transfer.complete",
				Decision:    "allowed",
				HostID:      hostID,
				Tenant:      tenant,
				WorkspaceID: attr.WorkspaceID,
				AgentID:     attr.AgentID,
				ThreadID:    attr.ThreadID,
				RequestID:   attr.RequestID,
				TransferID:  transferID,
				Path:        target,
				FileID:      fid,
				Bytes:       total,
				SHA256:      digest,
				Metadata:    map[string]string{"direction": "pull"},
			})
		}
	}
	return n, nil
}

// Status returns the current state of a transfer.
func (m *Manager) Status(tenant, transferID string) (protocol.TransferStatus, error) {
	sess, err := m.lookup(tenant, transferID)
	if err != nil {
		return protocol.TransferStatus{}, err
	}
	sess.mu.Lock()
	defer sess.mu.Unlock()
	sess.lastAccess = m.currentTime()
	return sess.status, nil
}

func (m *Manager) currentTime() time.Time {
	m.mu.Lock()
	fn := m.now
	m.mu.Unlock()
	if fn == nil {
		return time.Now()
	}
	return fn()
}

func (m *Manager) lookup(tenant, transferID string) (*session, error) {
	m.mu.Lock()
	m.evictStaleLocked(m.now())
	sess, ok := m.sessions[transferID]
	m.mu.Unlock()
	if !ok {
		return nil, fmt.Errorf("transfer not found: %s", transferID)
	}
	if tenant != "" && sess.tenant != tenant {
		return nil, errors.New("transfer belongs to another tenant")
	}
	return sess, nil
}

// RunHelper dispatches `vorteo-node _fs-helper transfer-*` subcommands under dropped tenant credentials.
func RunHelper(mode string, stdin io.Reader, stdout io.Writer) error {
	switch mode {
	case "transfer-pull-stat":
		var req PullStatRequest
		if err := json.NewDecoder(io.LimitReader(stdin, 1<<20)).Decode(&req); err != nil {
			return json.NewEncoder(stdout).Encode(PullStatResponse{Error: err.Error()})
		}
		if req.Access.Profile == protocol.ProfileMultiTenantSystem && os.Geteuid() == 0 {
			return json.NewEncoder(stdout).Encode(PullStatResponse{Error: "refusing multi-tenant transfer helper execution as root (euid=0)"})
		}
		size, digest, fid, err := pullStatLocal(req.Access, req.Path)
		if err != nil {
			return json.NewEncoder(stdout).Encode(PullStatResponse{Error: err.Error()})
		}
		return json.NewEncoder(stdout).Encode(PullStatResponse{Size: size, SHA256: digest, FileID: fid})

	case "transfer-pull-chunk":
		var req PullChunkRequest
		if err := json.NewDecoder(io.LimitReader(stdin, 1<<20)).Decode(&req); err != nil {
			return err
		}
		if req.Access.Profile == protocol.ProfileMultiTenantSystem && os.Geteuid() == 0 {
			return errors.New("refusing multi-tenant transfer helper execution as root (euid=0)")
		}
		if req.Length < 0 || req.Length > protocol.DefaultChunkBytes {
			return errors.New("invalid chunk length")
		}
		_, err := pullChunkLocal(req.Access, req.Path, req.ExpectedFileID, req.Offset, req.Length, stdout)
		return err

	case "transfer-push-publish":
		br := bufio.NewReaderSize(stdin, 64*1024)
		headerLine, err := br.ReadBytes('\n')
		if err != nil {
			return json.NewEncoder(stdout).Encode(PushPublishResponse{Error: fmt.Sprintf("read publish header: %v", err)})
		}
		var req PushPublishRequest
		if err := json.Unmarshal(headerLine, &req); err != nil {
			return json.NewEncoder(stdout).Encode(PushPublishResponse{Error: fmt.Sprintf("decode publish header: %v", err)})
		}
		if req.Access.Profile == protocol.ProfileMultiTenantSystem && os.Geteuid() == 0 {
			return json.NewEncoder(stdout).Encode(PushPublishResponse{Error: "refusing multi-tenant transfer helper execution as root (euid=0)"})
		}
		already, err := publishLocalStream(req.Access, req.TargetPath, req.ExpectedSHA256, req.ExpectedSize, req.Overwrite, br)
		if err != nil {
			return json.NewEncoder(stdout).Encode(PushPublishResponse{Error: err.Error()})
		}
		return json.NewEncoder(stdout).Encode(PushPublishResponse{
			SHA256:         req.ExpectedSHA256,
			Size:           req.ExpectedSize,
			AlreadyMatched: already,
		})

	default:
		return fmt.Errorf("unknown transfer helper mode %q", mode)
	}
}

func (m *Manager) helperCmd(access profile.AccessContext, mode string) (*exec.Cmd, error) {
	u, err := sys.LookupOSUser(access.OSUser)
	if err != nil {
		return nil, fmt.Errorf("multi-tenant osUser %q lookup failed: %w", access.OSUser, err)
	}
	bin := m.HelperBin
	if bin == "" {
		bin, err = os.Executable()
		if err != nil {
			return nil, fmt.Errorf("resolve helper executable: %w", err)
		}
	}
	cmd := exec.Command(bin, "_fs-helper", mode)
	cmd.Env = []string{
		"PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
		"HOME=" + u.HomeDir,
		"USER=" + u.Username,
		"LANG=en_US.UTF-8",
	}
	if os.Geteuid() == 0 || uint32(os.Geteuid()) != u.UID {
		sys.ConfigureCommand(cmd, &u)
	} else {
		sys.ConfigureCommand(cmd, nil)
	}
	return cmd, nil
}

func (m *Manager) pullStatViaHelper(access profile.AccessContext, path string) (int64, string, string, error) {
	cmd, err := m.helperCmd(access, "transfer-pull-stat")
	if err != nil {
		return 0, "", "", err
	}
	payload, err := json.Marshal(PullStatRequest{Access: access, Path: path})
	if err != nil {
		return 0, "", "", err
	}
	cmd.Stdin = bytes.NewReader(payload)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return 0, "", "", fmt.Errorf("transfer pull-stat helper failed: %s (%w)", strings.TrimSpace(stderr.String()), err)
	}
	var resp PullStatResponse
	if err := json.Unmarshal(stdout.Bytes(), &resp); err != nil {
		return 0, "", "", err
	}
	if resp.Error != "" {
		return 0, "", "", errors.New(resp.Error)
	}
	return resp.Size, resp.SHA256, resp.FileID, nil
}

func (m *Manager) pullChunkViaHelper(access profile.AccessContext, path, expectedFID string, offset, length int64, dst io.Writer) (int64, error) {
	cmd, err := m.helperCmd(access, "transfer-pull-chunk")
	if err != nil {
		return 0, err
	}
	payload, err := json.Marshal(PullChunkRequest{
		Access:         access,
		Path:           path,
		ExpectedFileID: expectedFID,
		Offset:         offset,
		Length:         length,
	})
	if err != nil {
		return 0, err
	}
	cmd.Stdin = bytes.NewReader(payload)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return 0, errors.New(msg)
		}
		return 0, err
	}
	n, err := dst.Write(stdout.Bytes())
	return int64(n), err
}

func (m *Manager) pushPublishViaHelper(access profile.AccessContext, partialPath, targetPath, expectedHash string, expectedSize int64, overwrite bool) (bool, error) {
	cmd, err := m.helperCmd(access, "transfer-push-publish")
	if err != nil {
		return false, err
	}
	header, err := json.Marshal(PushPublishRequest{
		Access:         access,
		TargetPath:     targetPath,
		ExpectedSHA256: expectedHash,
		ExpectedSize:   expectedSize,
		Overwrite:      overwrite,
	})
	if err != nil {
		return false, err
	}
	header = append(header, '\n')
	pf, err := os.Open(partialPath)
	if err != nil {
		return false, err
	}
	defer pf.Close()

	cmd.Stdin = io.MultiReader(bytes.NewReader(header), pf)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return false, fmt.Errorf("transfer push-publish helper failed: %s (%w)", strings.TrimSpace(stderr.String()), err)
	}
	var resp PushPublishResponse
	if err := json.Unmarshal(stdout.Bytes(), &resp); err != nil {
		return false, err
	}
	if resp.Error != "" {
		return false, errors.New(resp.Error)
	}
	return resp.AlreadyMatched, nil
}

func pullStatLocal(access profile.AccessContext, resolved string) (int64, string, string, error) {
	f, info, fid, err := access.OpenRegularNoFollow(resolved, os.O_RDONLY, true)
	if err != nil {
		return 0, "", "", err
	}
	defer f.Close()
	// Check size limit BEFORE hashing to avoid CPU/disk DoS on oversized files.
	if info.Size() > protocol.MaxTransferBytes {
		return 0, "", "", errors.New("file exceeds transfer size limit")
	}
	digest, size, err := hashFile(f)
	if err != nil {
		return 0, "", "", err
	}
	if size > protocol.MaxTransferBytes {
		return 0, "", "", errors.New("file exceeds transfer size limit")
	}
	return size, digest, fid, nil
}

func pullChunkLocal(access profile.AccessContext, target, expectedFID string, offset, length int64, dst io.Writer) (int64, error) {
	f, _, fid, err := access.OpenRegularNoFollow(target, os.O_RDONLY, true)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	if expectedFID != "" && fid != expectedFID {
		return 0, errors.New("source file identity changed mid-transfer")
	}
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return 0, err
	}
	n, err := io.CopyN(dst, f, length)
	if err != nil && !errors.Is(err, io.EOF) {
		return n, err
	}
	return n, nil
}

func publishLocalFromFile(access profile.AccessContext, partialPath, targetPath, expectedHash string, expectedSize int64, overwrite bool) (bool, error) {
	pf, err := os.Open(partialPath)
	if err != nil {
		return false, err
	}
	defer pf.Close()
	return publishLocalStream(access, targetPath, expectedHash, expectedSize, overwrite, pf)
}

func publishLocalStream(access profile.AccessContext, targetPath, expectedHash string, expectedSize int64, overwrite bool, src io.Reader) (bool, error) {
	rootDir, relPath, err := access.ResolveInRoot(targetPath)
	if err != nil {
		return false, err
	}
	if rootDir != "" {
		r, err := os.OpenRoot(rootDir)
		if err != nil {
			return false, err
		}
		defer r.Close()
		if !overwrite {
			if existing, openErr := r.OpenFile(relPath, os.O_RDONLY|syscall.O_NOFOLLOW, 0); openErr == nil {
				existDigest, existSize, hErr := hashFile(existing)
				existing.Close()
				if hErr == nil && existDigest == expectedHash && existSize == expectedSize {
					return true, nil
				}
				return false, errors.New("destination file already exists and differs")
			} else if !errors.Is(openErr, os.ErrNotExist) {
				return false, openErr
			}
		}
		gotDigest, gotSize, err := profile.WriteStreamAtomicInRoot(r, rootDir, relPath, io.LimitReader(src, protocol.MaxTransferBytes+1), 0644)
		if err != nil {
			return false, err
		}
		if gotSize != expectedSize || (expectedHash != "" && gotDigest != expectedHash) {
			_ = r.Remove(relPath)
			return false, errors.New("published stream verification mismatch")
		}
		return false, nil
	}

	// Unrestricted full-user profile: still refuse symlinks and check collision safely.
	if !overwrite {
		if existing, openErr := os.OpenFile(relPath, os.O_RDONLY|syscall.O_NOFOLLOW, 0); openErr == nil {
			existDigest, existSize, hErr := hashFile(existing)
			existing.Close()
			if hErr == nil && existDigest == expectedHash && existSize == expectedSize {
				return true, nil
			}
			return false, errors.New("destination file already exists and differs")
		} else if !errors.Is(openErr, os.ErrNotExist) {
			return false, openErr
		}
	}
	if linfo, err := os.Lstat(relPath); err == nil && linfo.Mode()&os.ModeSymlink != 0 {
		return false, errors.New("refusing to publish through symlink")
	}
	if err := os.MkdirAll(filepath.Dir(relPath), 0755); err != nil {
		return false, err
	}
	tmp, err := os.CreateTemp(filepath.Dir(relPath), ".vorteo-pub-*")
	if err != nil {
		return false, err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	h := sha256.New()
	gotSize, err := io.Copy(io.MultiWriter(tmp, h), io.LimitReader(src, protocol.MaxTransferBytes+1))
	if err != nil {
		tmp.Close()
		return false, err
	}
	if err := tmp.Chmod(0644); err != nil {
		tmp.Close()
		return false, err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return false, err
	}
	if err := tmp.Close(); err != nil {
		return false, err
	}
	gotDigest := hex.EncodeToString(h.Sum(nil))
	if gotSize != expectedSize || (expectedHash != "" && gotDigest != expectedHash) {
		return false, errors.New("published stream verification mismatch")
	}
	if err := os.Rename(tmpName, relPath); err != nil {
		return false, err
	}
	return false, nil
}

func hashFile(r io.Reader) (string, int64, error) {
	h := sha256.New()
	n, err := io.Copy(h, r)
	if err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), n, nil
}
