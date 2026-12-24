// Package identity manages ECDSA P-256 node/host identities, pinned mTLS,
// private state directories, and linked host peer records.
package identity

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

const (
	// NodeTLSServerName is the fixed SAN used for pinned mTLS verification.
	NodeTLSServerName = "vorteo-node"
)

// PeerGrant describes a linked Vorteo Host and the local authority granted to it.
type PeerGrant struct {
	HostID          string                `json:"hostId"`
	Label           string                `json:"label"`
	Fingerprint     string                `json:"fingerprint"`
	CertPEM         string                `json:"certPem"`
	Endpoint        string                `json:"endpoint,omitempty"`     // used for outbound reverse-dial & witness push
	Direction       string                `json:"direction"`              // "inbound" | "outbound" | "both"
	Tenant          string                `json:"tenant"`                 // caller Host grouping label
	AllowedRoots    []string              `json:"allowedRoots,omitempty"` // required in scoped-user
	DefaultRoot     string                `json:"defaultRoot,omitempty"`
	Capabilities    []protocol.Capability `json:"capabilities"`
	ShareWeight     float64               `json:"shareWeight,omitempty"`     // default 1.0
	MaxStorageBytes int64                 `json:"maxStorageBytes,omitempty"` // 0 = unlimited (Tier 1 soft quota)
	LinkedAt        int64                 `json:"linkedAt"`
	Revoked         bool                  `json:"revoked,omitempty"`
	RevokedAt       int64                 `json:"revokedAt,omitempty"`
}

// Config is the local Node configuration stored in <stateDir>/config.json.
type Config struct {
	NodeID              string                    `json:"nodeId"`
	Name                string                    `json:"name"`
	Profile             protocol.ExecutionProfile `json:"profile"`
	AuditMode           protocol.AuditMode        `json:"auditMode"`
	ListenAddr          string                    `json:"listenAddr"`
	PressureSocket      string                    `json:"pressureSocket,omitempty"`
	UpdateChannel       string                    `json:"updateChannel"`
	UpdateManifestURL   string                    `json:"updateManifestUrl,omitempty"`
	UpdatePublicKey     string                    `json:"updatePublicKey,omitempty"`     // hex-encoded Ed25519 pubkey
	MaxMemoryMiB        int64                     `json:"maxMemoryMiB,omitempty"`        // 0 = auto-detect
	ReservedOSMiB       int64                     `json:"reservedOsMiB,omitempty"`       // default 16384 or 15%
	MinFreeDiskBytes    int64                     `json:"minFreeDiskBytes,omitempty"`    // 0 = disabled (OS free-disk floor)
	MaxMemoryPercent    int                       `json:"maxMemoryPercent,omitempty"`    // share of machine RAM jobs may reserve; 0 or 100 = uncapped
	MaxCPUPercent       int                       `json:"maxCpuPercent,omitempty"`       // share of machine CPU cores jobs may use; 0 or 100 = uncapped
	MaxDiskPercent      int                       `json:"maxDiskPercent,omitempty"`      // highest disk fullness at which jobs may run; 0 or 100 = uncapped
	Governor            string                    `json:"governor,omitempty"`            // "" | "none" | "steward"
	GovernorStatusPath  string                    `json:"governorStatusPath,omitempty"`  // optional governor snapshot path
	GovernorWrapCommand string                    `json:"governorWrapCommand,omitempty"` // optional governor wrapper binary
	GovernorWrapMinMiB  int64                     `json:"governorWrapMinMiB,omitempty"`  // minimum job MiB to wrap (default 4096)
	AllowedRoots        []string                  `json:"allowedRoots,omitempty"`        // default roots for scoped-user
	DefaultRoot         string                    `json:"defaultRoot,omitempty"`
	PauseOnBattery      bool                      `json:"pauseOnBattery,omitempty"` // pause admitting queued jobs while on battery power
	KeepAwakeOnAC       bool                      `json:"keepAwakeOnAC,omitempty"`  // prevent system sleep while on AC power
	FollowHostRelease   *bool                     `json:"followHostRelease,omitempty"`
	AllowHostUpdates    *bool                     `json:"allowHostUpdates,omitempty"` // allow linked Hosts to initiate signed self-updates (default true on full-user)
}

// Resource cap slider ranges accepted from local preferences and CLI flags.
const (
	MinResourceCapPercent = 10
	MinDiskCapPercent     = 50
)

// ValidResourceCapPercent reports whether pct is an acceptable RAM or CPU cap
// (0 clears the cap).
func ValidResourceCapPercent(pct int) bool {
	return pct == 0 || (pct >= MinResourceCapPercent && pct <= 100)
}

// ValidDiskCapPercent reports whether pct is an acceptable disk fullness cap
// (0 clears the cap).
func ValidDiskCapPercent(pct int) bool {
	return pct == 0 || (pct >= MinDiskCapPercent && pct <= 100)
}

// EffectiveCapPercent normalizes a stored cap: unset and out-of-range values mean 100.
func EffectiveCapPercent(pct int) int {
	if pct <= 0 || pct > 100 {
		return 100
	}
	return pct
}

// HostUpdatesAllowed reports whether linked Hosts are permitted to trigger signed
// self-updates via POST /v1/update. Defaults to true for full-user, false for scoped-user.
func (c Config) HostUpdatesAllowed() bool {
	if c.AllowHostUpdates != nil {
		return *c.AllowHostUpdates
	}
	return c.Profile == protocol.ProfileFullUser
}

func (c Config) CanFollowHostRelease() bool {
	return c.HostUpdatesAllowed() && c.UpdateManifestURL == ""
}

// FollowsHostRelease never grants update authority. Manual updates have
// their own existing permission, and custom manifest sources stay local.
func (c Config) FollowsHostRelease() bool {
	return c.CanFollowHostRelease() && (c.FollowHostRelease == nil || *c.FollowHostRelease)
}

type fileMeta struct {
	exists  bool
	modTime time.Time
	size    int64
	dev     uint64
	ino     uint64
}

func statFileMeta(path string) fileMeta {
	info, err := os.Stat(path)
	if err != nil {
		return fileMeta{}
	}
	m := fileMeta{
		exists:  true,
		modTime: info.ModTime(),
		size:    info.Size(),
	}
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		m.dev = uint64(st.Dev)
		m.ino = uint64(st.Ino)
	}
	return m
}

// Store owns a Node's state directory, identity keypair, config, and peer grants.
type Store struct {
	Root string
	Cert tls.Certificate
	FP   string
	Key  *ecdsa.PrivateKey

	mu        sync.RWMutex
	config    Config
	peers     map[string]PeerGrant // keyed by SHA-256 cert fingerprint
	peersMeta fileMeta
}

// FingerprintDER returns the lowercase hex SHA-256 digest of a DER certificate.
func FingerprintDER(der []byte) string {
	sum := sha256.Sum256(der)
	return hex.EncodeToString(sum[:])
}

// FingerprintPEM parses a single PEM certificate and returns its SHA-256 fingerprint.
func FingerprintPEM(certPEM []byte) (string, *x509.Certificate, error) {
	block, rest := pem.Decode(certPEM)
	if block == nil || block.Type != "CERTIFICATE" {
		return "", nil, errors.New("expected PEM CERTIFICATE block")
	}
	if len(rest) > 0 {
		// Allow trailing whitespace only.
		for _, b := range rest {
			if b != '\n' && b != '\r' && b != ' ' && b != '\t' {
				return "", nil, errors.New("unexpected trailing data after PEM certificate")
			}
		}
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return "", nil, err
	}
	return FingerprintDER(block.Bytes), cert, nil
}

// GenerateSelfSignedCert creates an ECDSA P-256 certificate valid for mutual TLS.
func GenerateSelfSignedCert(commonName string) (certPEM, keyPEM []byte, fp string, err error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, nil, "", err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return nil, nil, "", err
	}
	now := time.Now()
	tmpl := x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: commonName},
		DNSNames:     []string{NodeTLSServerName},
		NotBefore:    now.Add(-5 * time.Minute),
		NotAfter:     now.AddDate(5, 0, 0),
		KeyUsage:     x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, &tmpl, &tmpl, &key.PublicKey, key)
	if err != nil {
		return nil, nil, "", err
	}
	privDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return nil, nil, "", err
	}
	certPEM = pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPEM = pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: privDER})
	return certPEM, keyPEM, FingerprintDER(der), nil
}

// RandomHex returns n random bytes hex-encoded.
func RandomHex(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// AtomicWriteFile writes data with mode perm via temp file + fsync + rename.
func AtomicWriteFile(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if err := tmp.Chmod(perm); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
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
	return os.Rename(tmpName, path)
}

// SaveJSON atomically writes v as indented JSON with mode 0600.
func SaveJSON(path string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return AtomicWriteFile(path, append(b, '\n'), 0600)
}

// LoadJSON reads and decodes JSON from path.
func LoadJSON(path string, v any) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}

// Init creates a brand-new private Node state directory and ECDSA P-256 identity.
func Init(root string, cfg Config) (*Store, error) {
	if !filepath.IsAbs(root) {
		return nil, errors.New("state directory must be an absolute path")
	}
	if !cfg.Profile.Valid() {
		return nil, fmt.Errorf("invalid execution profile: %q", cfg.Profile)
	}
	if cfg.AuditMode == "" {
		cfg.AuditMode = protocol.AuditModeBuffered
	}
	if cfg.UpdateChannel == "" {
		cfg.UpdateChannel = "beta"
	}
	if cfg.ListenAddr == "" {
		cfg.ListenAddr = "127.0.0.1:9443"
	}
	if cfg.NodeID == "" {
		id, err := RandomHex(8)
		if err != nil {
			return nil, err
		}
		cfg.NodeID = "node_" + id
	}
	if cfg.Name == "" {
		host, _ := os.Hostname()
		if host == "" {
			host = cfg.NodeID
		}
		cfg.Name = host
	}
	if err := os.MkdirAll(root, 0700); err != nil {
		return nil, err
	}
	if err := os.Chmod(root, 0700); err != nil {
		return nil, err
	}
	for _, sub := range []string{"audit", "jobs", "transfers", "releases", "staging"} {
		if err := os.MkdirAll(filepath.Join(root, sub), 0700); err != nil {
			return nil, err
		}
	}

	certPath := filepath.Join(root, "node.crt")
	keyPath := filepath.Join(root, "node.key")
	if _, err := os.Lstat(certPath); errors.Is(err, os.ErrNotExist) {
		certPEM, keyPEM, _, err := GenerateSelfSignedCert("Vorteo Node " + cfg.NodeID)
		if err != nil {
			return nil, err
		}
		if err := AtomicWriteFile(certPath, certPEM, 0600); err != nil {
			return nil, err
		}
		if err := AtomicWriteFile(keyPath, keyPEM, 0600); err != nil {
			return nil, err
		}
	}
	if err := SaveJSON(filepath.Join(root, "config.json"), cfg); err != nil {
		return nil, err
	}
	peersPath := filepath.Join(root, "peers.json")
	if _, err := os.Lstat(peersPath); errors.Is(err, os.ErrNotExist) {
		if err := SaveJSON(peersPath, []PeerGrant{}); err != nil {
			return nil, err
		}
	}
	return Open(root)
}

// Open validates and loads an existing private Node state directory.
func Open(root string) (*Store, error) {
	if !filepath.IsAbs(root) {
		return nil, errors.New("state directory must be an absolute path")
	}
	info, err := os.Lstat(root)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, errors.New("state path must be a real directory")
	}
	if info.Mode().Perm()&0077 != 0 {
		return nil, errors.New("state directory must not be group/world accessible (require 0700)")
	}
	var cfg Config
	if err := LoadJSON(filepath.Join(root, "config.json"), &cfg); err != nil {
		return nil, err
	}
	if !cfg.Profile.Valid() {
		if cfg.Profile == "multi-tenant-system" {
			return nil, errors.New("profile \"multi-tenant-system\" was removed in zero-root vorteo-node: run one unprivileged \"full-user\" Node per OS user account instead (preserving your existing state directory untouched)")
		}
		return nil, fmt.Errorf("invalid profile in config.json: %q", cfg.Profile)
	}
	cert, err := tls.LoadX509KeyPair(filepath.Join(root, "node.crt"), filepath.Join(root, "node.key"))
	if err != nil {
		return nil, err
	}
	ecKey, ok := cert.PrivateKey.(*ecdsa.PrivateKey)
	if !ok {
		return nil, errors.New("node private key must be ECDSA P-256")
	}
	peersPath := filepath.Join(root, "peers.json")
	var peerList []PeerGrant
	if err := LoadJSON(peersPath, &peerList); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	peers := make(map[string]PeerGrant, len(peerList))
	for _, p := range peerList {
		peers[p.Fingerprint] = p
	}
	return &Store{
		Root:      root,
		Cert:      cert,
		FP:        FingerprintDER(cert.Certificate[0]),
		Key:       ecKey,
		config:    cfg,
		peers:     peers,
		peersMeta: statFileMeta(peersPath),
	}, nil
}

// Path joins elements beneath the Node state root.
func (s *Store) Path(parts ...string) string {
	return filepath.Join(append([]string{s.Root}, parts...)...)
}

// Config returns a copy of the current Node configuration.
func (s *Store) Config() Config {
	s.mu.RLock()
	defer s.mu.RUnlock()
	cp := s.config
	cp.AllowedRoots = append([]string(nil), s.config.AllowedRoots...)
	return cp
}

// UpdateConfig persists an updated configuration atomically.
func (s *Store) UpdateConfig(fn func(*Config) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.config
	if err := fn(&next); err != nil {
		return err
	}
	if !next.Profile.Valid() {
		return fmt.Errorf("invalid execution profile: %q", next.Profile)
	}
	if err := SaveJSON(s.Path("config.json"), next); err != nil {
		return err
	}
	s.config = next
	return nil
}

// CertPEM returns the Node's PEM-encoded public certificate.
func (s *Store) CertPEM() ([]byte, error) {
	return os.ReadFile(s.Path("node.crt"))
}

// AddOrUpdatePeer pins a linked Host peer and saves peers.json atomically.
func (s *Store) AddOrUpdatePeer(grant PeerGrant) error {
	fp, _, err := FingerprintPEM([]byte(grant.CertPEM))
	if err != nil {
		return fmt.Errorf("invalid peer certificate: %w", err)
	}
	if grant.Fingerprint != "" && grant.Fingerprint != fp {
		return errors.New("peer certificate fingerprint mismatch")
	}
	grant.Fingerprint = fp
	if grant.HostID == "" {
		return errors.New("hostId is required")
	}
	if grant.Tenant == "" {
		grant.Tenant = grant.HostID
	}
	if grant.ShareWeight <= 0 {
		grant.ShareWeight = 1.0
	}
	if grant.LinkedAt == 0 {
		grant.LinkedAt = time.Now().Unix()
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	_ = s.reloadPeersLocked()
	s.peers[fp] = grant
	return s.savePeersLocked()
}

// RevokePeer marks ALL linked Host entries matching hostId or fingerprint as revoked immediately.
func (s *Store) RevokePeer(idOrFP string) (PeerGrant, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	_ = s.reloadPeersLocked()
	now := time.Now().Unix()
	var revoked PeerGrant
	matched := 0
	for fp, p := range s.peers {
		if fp == idOrFP || p.HostID == idOrFP {
			p.Revoked = true
			p.RevokedAt = now
			s.peers[fp] = p
			revoked = p
			matched++
		}
	}
	if matched == 0 {
		return PeerGrant{}, fmt.Errorf("peer not found: %s", idOrFP)
	}
	if err := s.savePeersLocked(); err != nil {
		return PeerGrant{}, err
	}
	return revoked, nil
}

// ReloadPeers unconditionally reloads peers.json from disk (e.g. on SIGHUP).
func (s *Store) ReloadPeers() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.reloadPeersForceLocked()
}

func (s *Store) maybeReloadPeers() {
	meta := statFileMeta(s.Path("peers.json"))
	s.mu.RLock()
	same := meta == s.peersMeta
	s.mu.RUnlock()
	if same {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_ = s.reloadPeersLocked()
}

func (s *Store) reloadPeersLocked() error {
	meta := statFileMeta(s.Path("peers.json"))
	if meta == s.peersMeta {
		return nil
	}
	return s.reloadPeersForceLocked()
}

func (s *Store) reloadPeersForceLocked() error {
	peersPath := s.Path("peers.json")
	meta := statFileMeta(peersPath)
	var peerList []PeerGrant
	if err := LoadJSON(peersPath, &peerList); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			s.peers = make(map[string]PeerGrant)
			s.peersMeta = meta
			return nil
		}
		return err
	}
	peers := make(map[string]PeerGrant, len(peerList))
	for _, p := range peerList {
		peers[p.Fingerprint] = p
	}
	s.peers = peers
	s.peersMeta = meta
	return nil
}

// LookupPeer returns an active (non-revoked) PeerGrant for the given certificate fingerprint.
func (s *Store) LookupPeer(fp string) (PeerGrant, bool) {
	s.maybeReloadPeers()
	s.mu.RLock()
	defer s.mu.RUnlock()
	p, ok := s.peers[fp]
	if !ok || p.Revoked {
		return PeerGrant{}, false
	}
	return p, true
}

// Peers returns a snapshot of all registered peers (active and revoked).
func (s *Store) Peers() []PeerGrant {
	s.maybeReloadPeers()
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]PeerGrant, 0, len(s.peers))
	for _, p := range s.peers {
		out = append(out, p)
	}
	return out
}

// ListPeers is an alias for Peers that returns all registered peers after live reload check.
func (s *Store) ListPeers() []PeerGrant {
	return s.Peers()
}

// ActivePeers returns all non-revoked peers.
func (s *Store) ActivePeers() []PeerGrant {
	s.maybeReloadPeers()
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]PeerGrant, 0, len(s.peers))
	for _, p := range s.peers {
		if !p.Revoked {
			out = append(out, p)
		}
	}
	return out
}

// ConsumePairingNonce records a pairing token nonce in stateDir to prevent replay attacks,
// pruning expired nonces at the same time.
func (s *Store) ConsumePairingNonce(nonce string, expiresAt int64, now time.Time) error {
	if nonce == "" {
		return errors.New("pairing nonce is required")
	}
	if expiresAt <= 0 {
		return errors.New("pairing token missing expiration")
	}
	nowSec := now.Unix()
	if nowSec > expiresAt {
		return errors.New("pairing token expired")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	noncePath := s.Path("consumed-nonces.json")
	nonces := make(map[string]int64)
	if err := LoadJSON(noncePath, &nonces); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	for k, exp := range nonces {
		if exp < nowSec {
			delete(nonces, k)
		}
	}
	if _, used := nonces[nonce]; used {
		return errors.New("pairing token nonce already consumed")
	}
	nonces[nonce] = expiresAt
	return SaveJSON(noncePath, nonces)
}

func (s *Store) savePeersLocked() error {
	list := make([]PeerGrant, 0, len(s.peers))
	for _, p := range s.peers {
		list = append(list, p)
	}
	peersPath := s.Path("peers.json")
	if err := SaveJSON(peersPath, list); err != nil {
		return err
	}
	s.peersMeta = statFileMeta(peersPath)
	return nil
}

// ServerTLSConfig builds a strict TLS 1.3 mTLS config that accepts ONLY active pinned peers.
func (s *Store) ServerTLSConfig() *tls.Config {
	return &tls.Config{
		MinVersion:   tls.VersionTLS13,
		Certificates: []tls.Certificate{s.Cert},
		ClientAuth:   tls.RequireAnyClientCert,
		NextProtos:   []string{"h2", "http/1.1"},
		VerifyPeerCertificate: func(rawCerts [][]byte, _ [][]*x509.Certificate) error {
			if len(rawCerts) == 0 {
				return errors.New("missing client certificate")
			}
			fp := FingerprintDER(rawCerts[0])
			if fp != s.FP {
				if _, ok := s.LookupPeer(fp); !ok {
					return errors.New("unknown or revoked peer certificate")
				}
			}
			cert, err := x509.ParseCertificate(rawCerts[0])
			if err != nil {
				return err
			}
			// Double-check certificate validity window.
			now := time.Now()
			if now.Before(cert.NotBefore) || now.After(cert.NotAfter) {
				return errors.New("peer certificate expired or not yet valid")
			}
			return nil
		},
	}
}

// ClientTLSConfig builds a strict TLS 1.3 mTLS config pinned to one exact Host certificate.
func (s *Store) ClientTLSConfig(expectedHostFP string, hostCertPEM []byte) (*tls.Config, error) {
	fp, _, err := FingerprintPEM(hostCertPEM)
	if err != nil {
		return nil, err
	}
	if expectedHostFP != "" && fp != expectedHostFP {
		return nil, errors.New("host certificate fingerprint mismatch")
	}
	return &tls.Config{
		MinVersion:         tls.VersionTLS13,
		Certificates:       []tls.Certificate{s.Cert},
		ServerName:         NodeTLSServerName,
		InsecureSkipVerify: true, // Verified via exact pinned SHA-256 fingerprint below.
		VerifyPeerCertificate: func(rawCerts [][]byte, _ [][]*x509.Certificate) error {
			if len(rawCerts) == 0 {
				return errors.New("missing server certificate")
			}
			if FingerprintDER(rawCerts[0]) != fp {
				return errors.New("pinned host certificate mismatch")
			}
			cert, err := x509.ParseCertificate(rawCerts[0])
			if err != nil {
				return err
			}
			now := time.Now()
			if now.Before(cert.NotBefore) || now.After(cert.NotAfter) {
				return errors.New("host certificate expired or not yet valid")
			}
			return nil
		},
	}, nil
}
