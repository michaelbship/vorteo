// Package updater implements Ed25519-verified channel manifests, dual-slot atomic
// binary replacement, and 60-second health-check automatic rollback.
package updater

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

// Artifact describes one OS/arch binary inside a release channel manifest.
type Artifact struct {
	URL    string `json:"url"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

// ManifestPayload is the canonical payload signed by the release Ed25519 key.
type ManifestPayload struct {
	Channel     string              `json:"channel"` // "beta" | "stable"
	Version     string              `json:"version"` // e.g. "26.12.100-beta.1"
	WireVersion int                 `json:"wireVersion"`
	PublishedAt int64               `json:"publishedAt"`
	Artifacts   map[string]Artifact `json:"artifacts"` // key: "<os>/<arch>", e.g. "darwin/arm64"
}

// SignedManifest wraps ManifestPayload with its base64-encoded Ed25519 signature.
type SignedManifest struct {
	Payload   json.RawMessage `json:"payload"`
	Signature string          `json:"signature"`
}

// SignManifest creates a SignedManifest using an Ed25519 private key.
func SignManifest(payload ManifestPayload, priv ed25519.PrivateKey) (SignedManifest, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return SignedManifest{}, err
	}
	sig := ed25519.Sign(priv, domainBytes(raw))
	return SignedManifest{
		Payload:   raw,
		Signature: base64.StdEncoding.EncodeToString(sig),
	}, nil
}

// VerifyManifest verifies the Ed25519 signature and parses the ManifestPayload.
func VerifyManifest(sm SignedManifest, pub ed25519.PublicKey) (ManifestPayload, error) {
	if len(pub) != ed25519.PublicKeySize {
		return ManifestPayload{}, errors.New("invalid Ed25519 public key size")
	}
	sig, err := base64.StdEncoding.DecodeString(sm.Signature)
	if err != nil || len(sig) != ed25519.SignatureSize {
		return ManifestPayload{}, errors.New("invalid manifest signature encoding")
	}
	if !ed25519.Verify(pub, domainBytes(sm.Payload), sig) {
		return ManifestPayload{}, errors.New("manifest signature verification failed")
	}
	var payload ManifestPayload
	if err := json.Unmarshal(sm.Payload, &payload); err != nil {
		return ManifestPayload{}, fmt.Errorf("invalid manifest payload: %w", err)
	}
	if payload.Version == "" || payload.Channel == "" {
		return ManifestPayload{}, errors.New("manifest missing channel or version")
	}
	return payload, nil
}

func domainBytes(raw []byte) []byte {
	return append([]byte("vorteo-node-manifest-v1\x00"), raw...)
}

// Manager handles staged downloads, atomic symlink swaps, and health-checked rollbacks.
type Manager struct {
	ReleasesDir string
	CurrentLink string
	PrevLink    string
	PubKey      ed25519.PublicKey
	HTTPClient  *http.Client
	RestartFn   func() error
	HealthFn    func(ctx context.Context) error
	RollbackTTL time.Duration
}

// ApplyResult summarizes an update attempt and whether rollback occurred.
type ApplyResult struct {
	PreviousTarget string `json:"previousTarget,omitempty"`
	NewVersion     string `json:"newVersion"`
	NewTarget      string `json:"newTarget"`
	RolledBack     bool   `json:"rolledBack"`
	Error          string `json:"error,omitempty"`
}

// ApplyFromManifest verifies a signed manifest, downloads and hashes the matching
// platform binary, atomically swaps CurrentLink, restarts, and auto-rolls back if
// HealthFn fails within RollbackTTL (default 60s).
func (m *Manager) ApplyFromManifest(ctx context.Context, sm SignedManifest, platformKey string) (ApplyResult, error) {
	if platformKey == "" {
		platformKey = runtime.GOOS + "/" + runtime.GOARCH
	}
	payload, err := VerifyManifest(sm, m.PubKey)
	if err != nil {
		return ApplyResult{}, err
	}
	art, ok := payload.Artifacts[platformKey]
	if !ok {
		return ApplyResult{}, fmt.Errorf("no artifact for platform %s in release %s", platformKey, payload.Version)
	}
	if !protocol.DigestRE.MatchString(art.SHA256) {
		return ApplyResult{}, errors.New("invalid artifact sha256 in manifest")
	}

	if err := os.MkdirAll(m.ReleasesDir, 0755); err != nil {
		return ApplyResult{}, err
	}
	destDir := filepath.Join(m.ReleasesDir, payload.Version)
	if err := os.MkdirAll(destDir, 0755); err != nil {
		return ApplyResult{}, err
	}
	destBin := filepath.Join(destDir, "vorteo-node")
	if err := m.downloadAndVerify(ctx, art, destBin); err != nil {
		return ApplyResult{}, err
	}

	prevTarget, _ := os.Readlink(m.CurrentLink)
	res := ApplyResult{
		PreviousTarget: prevTarget,
		NewVersion:     payload.Version,
		NewTarget:      destBin,
	}

	if prevTarget != "" {
		_ = atomicSymlink(prevTarget, m.PrevLink)
	}
	if err := atomicSymlink(destBin, m.CurrentLink); err != nil {
		return res, fmt.Errorf("atomic symlink swap failed: %w", err)
	}

	rollback := func(cause error) (ApplyResult, error) {
		res.Error = cause.Error()
		if prevTarget != "" {
			if rbErr := atomicSymlink(prevTarget, m.CurrentLink); rbErr == nil {
				res.RolledBack = true
				if m.RestartFn != nil {
					_ = m.RestartFn()
				}
			}
		}
		return res, cause
	}

	if m.RestartFn != nil {
		if err := m.RestartFn(); err != nil {
			return rollback(fmt.Errorf("restart failed: %w", err))
		}
	}

	ttl := m.RollbackTTL
	if ttl <= 0 {
		ttl = 60 * time.Second
	}
	if m.HealthFn != nil {
		hCtx, cancel := context.WithTimeout(ctx, ttl)
		defer cancel()
		if err := m.waitForHealth(hCtx); err != nil {
			return rollback(fmt.Errorf("post-update health check failed within %s: %w", ttl, err))
		}
	}
	return res, nil
}

func (m *Manager) waitForHealth(ctx context.Context) error {
	var lastErr error
	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()
	for {
		if err := m.HealthFn(ctx); err == nil {
			return nil
		} else {
			lastErr = err
		}
		select {
		case <-ctx.Done():
			if lastErr != nil {
				return lastErr
			}
			return ctx.Err()
		case <-ticker.C:
		}
	}
}

func (m *Manager) downloadAndVerify(ctx context.Context, art Artifact, destBin string) error {
	client := m.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 5 * time.Minute}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, art.URL, nil)
	if err != nil {
		return err
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("artifact download failed with HTTP %d", resp.StatusCode)
	}
	tmp, err := os.CreateTemp(filepath.Dir(destBin), ".dl-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)

	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, h), resp.Body)
	if err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Chmod(0755); err != nil {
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
	if art.Size > 0 && n != art.Size {
		return fmt.Errorf("downloaded size %d != manifest size %d", n, art.Size)
	}
	gotHash := hex.EncodeToString(h.Sum(nil))
	if gotHash != art.SHA256 {
		return fmt.Errorf("downloaded SHA-256 %s != manifest %s", gotHash, art.SHA256)
	}
	return os.Rename(tmpName, destBin)
}

func atomicSymlink(target, linkPath string) error {
	if err := os.MkdirAll(filepath.Dir(linkPath), 0755); err != nil {
		return err
	}
	tmpLink := linkPath + ".tmp-" + fmt.Sprintf("%d", time.Now().UnixNano())
	if err := os.Symlink(target, tmpLink); err != nil {
		return err
	}
	if err := os.Rename(tmpLink, linkPath); err != nil {
		_ = os.Remove(tmpLink)
		return err
	}
	return nil
}

// ParseHexPubKey parses a 64-char hex Ed25519 public key.
func ParseHexPubKey(hexKey string) (ed25519.PublicKey, error) {
	b, err := hex.DecodeString(hexKey)
	if err != nil || len(b) != ed25519.PublicKeySize {
		return nil, errors.New("invalid hex Ed25519 public key")
	}
	return ed25519.PublicKey(b), nil
}

// FetchSignedManifest downloads a SignedManifest JSON from url.
func FetchSignedManifest(ctx context.Context, client *http.Client, url string) (SignedManifest, error) {
	if client == nil {
		client = &http.Client{Timeout: 30 * time.Second}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return SignedManifest{}, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return SignedManifest{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return SignedManifest{}, fmt.Errorf("manifest fetch returned HTTP %d", resp.StatusCode)
	}
	var sm SignedManifest
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&sm); err != nil {
		return SignedManifest{}, err
	}
	return sm, nil
}

// PersistPendingUpdate saves a small marker for operator observability.
func PersistPendingUpdate(stateDir string, res ApplyResult) error {
	return identity.SaveJSON(filepath.Join(stateDir, "last-update.json"), res)
}
