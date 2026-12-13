// Package transfer implements resumable, SHA-256 verified, 4 MiB chunked multi-GB
// transfers with open-time dev:ino verification and crash-safe atomic publication.
package transfer

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/audit"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/profile"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

type session struct {
	mu           sync.Mutex
	status       protocol.TransferStatus
	tenant       string
	hostID       string
	partialPath  string
	targetPath   string
	expectedHash string
	overwrite    bool
	attribution  protocol.Attribution
}

// Manager coordinates active resumable push and pull transfer sessions.
type Manager struct {
	stageDir string
	auditLog *audit.Logger

	mu       sync.Mutex
	sessions map[string]*session
}

// New creates a transfer manager storing staging partials in stageDir.
func New(stageDir string, aud *audit.Logger) (*Manager, error) {
	if err := os.MkdirAll(stageDir, 0700); err != nil {
		return nil, err
	}
	return &Manager{
		stageDir: stageDir,
		auditLog: aud,
		sessions: make(map[string]*session),
	}, nil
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

	m.mu.Lock()
	if req.TransferID != "" {
		if existing, ok := m.sessions[req.TransferID]; ok {
			if existing.tenant != access.Peer.Tenant {
				m.mu.Unlock()
				return protocol.TransferStatus{}, errors.New("transfer belongs to another tenant")
			}
			existing.mu.Lock()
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
		status: protocol.TransferStatus{
			TransferID: transferID,
			Direction:  req.Direction,
			Path:       resolved,
			State:      "active",
		},
	}

	if req.Direction == "pull" {
		// Open-time verification: refuse symlinks and extra hard links for pulled artifacts.
		f, info, fid, err := access.OpenRegularNoFollow(resolved, os.O_RDONLY, true)
		if err != nil {
			return protocol.TransferStatus{}, err
		}
		digest, size, err := hashFile(f)
		f.Close()
		if err != nil {
			return protocol.TransferStatus{}, err
		}
		if size > protocol.MaxTransferBytes {
			return protocol.TransferStatus{}, errors.New("file exceeds transfer size limit")
		}
		sess.status.TotalBytes = info.Size()
		sess.status.SHA256 = digest
		sess.status.FileID = fid
	} else {
		if req.TotalBytes < 0 || req.TotalBytes > protocol.MaxTransferBytes {
			return protocol.TransferStatus{}, errors.New("invalid totalBytes")
		}
		if req.ExpectedSHA256 != "" && !protocol.DigestRE.MatchString(req.ExpectedSHA256) {
			return protocol.TransferStatus{}, errors.New("expectedSha256 must be 64 lowercase hex chars")
		}
		if err := os.MkdirAll(filepath.Dir(resolved), 0755); err != nil {
			return protocol.TransferStatus{}, err
		}
		partial := filepath.Join(m.stageDir, transferID+".part")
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
		TransferID:  transferID,
		Path:        resolved,
		FileID:      sess.status.FileID,
		Bytes:       sess.status.TotalBytes,
		SHA256:      sess.status.SHA256,
		Metadata:    map[string]string{"direction": req.Direction},
	}); err != nil {
		return protocol.TransferStatus{}, fmt.Errorf("audit refused transfer init: %w", err)
	}

	m.mu.Lock()
	m.sessions[transferID] = sess
	m.mu.Unlock()
	return sess.status, nil
}

// WriteChunk appends or resumes bytes at offset into a push transfer's staging file.
func (m *Manager) WriteChunk(tenant, transferID string, offset int64, body io.Reader) (protocol.TransferStatus, error) {
	sess, err := m.lookup(tenant, transferID)
	if err != nil {
		return protocol.TransferStatus{}, err
	}
	sess.mu.Lock()
	defer sess.mu.Unlock()
	if sess.status.Direction != "push" || sess.status.State != "active" {
		return protocol.TransferStatus{}, errors.New("transfer not accepting push chunks")
	}
	if offset < 0 || offset > sess.status.ReceivedBytes {
		return protocol.TransferStatus{}, fmt.Errorf("invalid chunk offset %d (expected <= %d)", offset, sess.status.ReceivedBytes)
	}
	f, err := os.OpenFile(sess.partialPath, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return protocol.TransferStatus{}, err
	}
	defer f.Close()
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return protocol.TransferStatus{}, err
	}
	limited := io.LimitReader(body, protocol.DefaultChunkBytes+1)
	n, err := io.Copy(f, limited)
	if err != nil {
		return protocol.TransferStatus{}, err
	}
	if n > protocol.DefaultChunkBytes {
		return protocol.TransferStatus{}, errors.New("chunk exceeds 4 MiB maximum")
	}
	end := offset + n
	if sess.status.TotalBytes > 0 && end > sess.status.TotalBytes {
		return protocol.TransferStatus{}, errors.New("chunk exceeds declared totalBytes")
	}
	if end > sess.status.ReceivedBytes {
		sess.status.ReceivedBytes = end
	}
	return sess.status, nil
}

// CompletePush verifies exact byte length + SHA-256 and atomically publishes the destination file.
func (m *Manager) CompletePush(access profile.AccessContext, transferID string) (protocol.TransferStatus, error) {
	sess, err := m.lookup(access.Peer.Tenant, transferID)
	if err != nil {
		return protocol.TransferStatus{}, err
	}
	sess.mu.Lock()
	defer sess.mu.Unlock()
	if sess.status.State == "completed" {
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
	if sess.status.TotalBytes > 0 && size != sess.status.TotalBytes {
		return protocol.TransferStatus{}, fmt.Errorf("incomplete upload: got %d of %d bytes", size, sess.status.TotalBytes)
	}
	if sess.expectedHash != "" && digest != sess.expectedHash {
		return protocol.TransferStatus{}, fmt.Errorf("SHA-256 mismatch: got %s expected %s", digest, sess.expectedHash)
	}
	// Check destination collision when overwrite is false, recovering crash-left identical files safely.
	if !sess.overwrite {
		if existing, err := os.Open(sess.targetPath); err == nil {
			existDigest, existSize, hErr := hashFile(existing)
			existing.Close()
			if hErr == nil && existDigest == digest && existSize == size {
				// Crash-safe idempotent recovery: destination already holds the exact verified bytes.
				_ = os.Remove(sess.partialPath)
				sess.status.SHA256 = digest
				sess.status.State = "completed"
				return sess.status, nil
			}
			return protocol.TransferStatus{}, errors.New("destination file already exists and differs")
		}
	}
	if err := publishFile(sess.partialPath, sess.targetPath); err != nil {
		return protocol.TransferStatus{}, err
	}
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
func (m *Manager) ReadChunk(access profile.AccessContext, transferID string, offset, length int64, dst io.Writer) (int64, error) {
	sess, err := m.lookup(access.Peer.Tenant, transferID)
	if err != nil {
		return 0, err
	}
	sess.mu.Lock()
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
	n, err := io.CopyN(dst, f, min(length, total-offset))
	if err != nil && !errors.Is(err, io.EOF) {
		return n, err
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
	return sess.status, nil
}

func (m *Manager) lookup(tenant, transferID string) (*session, error) {
	m.mu.Lock()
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

func hashFile(r io.Reader) (string, int64, error) {
	h := sha256.New()
	n, err := io.Copy(h, r)
	if err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), n, nil
}

// publishFile moves src to dst atomically, falling back to temp-copy+rename across mount points.
func publishFile(src, dst string) error {
	if err := os.Rename(src, dst); err == nil {
		return nil
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp, err := os.CreateTemp(filepath.Dir(dst), ".vorteo-pub-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if _, err := io.Copy(tmp, in); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, dst); err != nil {
		return err
	}
	_ = os.Remove(src)
	return nil
}
