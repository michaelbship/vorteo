package daemon

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"testing"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/updater"
)

func TestValidateManifestURL(t *testing.T) {
	allowed := []string{
		"https://github.com/terran-labs/vorteo/releases/download/node-26.12.15-beta.11/beta.json",
		"https://github.com/terran-labs/vorteo/releases/download/node-26.12.15/stable.json",
	}
	for _, u := range allowed {
		if err := ValidateManifestURL(u, ""); err != nil {
			t.Fatalf("expected %q to be allowed, got: %v", u, err)
		}
	}

	denied := []string{
		"https://evil.example.com/node-1/beta.json",
		"https://github.com/terran-labs/vorteo/releases/download/node-1/../other/beta.json",
		"https://github.com/terran-labs/vorteo/releases/download/release-26.12.15/beta.json",
		"https://github.com/terran-labs/vorteo/releases/download/node-1/beta.json?x=1",
		"http://github.com/terran-labs/vorteo/releases/download/node-1/beta.json",
	}
	for _, u := range denied {
		if err := ValidateManifestURL(u, ""); err == nil {
			t.Fatalf("expected %q to be denied, got nil", u)
		}
	}

	// Explicitly configured manifest URL is allowed when matched verbatim.
	if err := ValidateManifestURL("http://127.0.0.1:8080/beta.json", "http://127.0.0.1:8080/beta.json"); err != nil {
		t.Fatalf("configured loopback URL should be allowed: %v", err)
	}
}

func startUpdateTestDaemon(t *testing.T, prof protocol.ExecutionProfile, cfgMut func(*identity.Config), peerCaps []protocol.Capability) (*NodeDaemon, *http.Client, string, func()) {
	t.Helper()
	stateDir := filepath.Join(t.TempDir(), "state")
	cfg := identity.Config{
		Name:       "update-test-worker",
		Profile:    prof,
		AuditMode:  protocol.AuditModeBuffered,
		ListenAddr: "127.0.0.1:0",
	}
	if prof == protocol.ProfileScopedUser {
		root := filepath.Join(t.TempDir(), "ws")
		if err := os.MkdirAll(root, 0755); err != nil {
			t.Fatal(err)
		}
		cfg.AllowedRoots = []string{root}
	}
	if cfgMut != nil {
		cfgMut(&cfg)
	}
	store, err := identity.Init(stateDir, cfg)
	if err != nil {
		t.Fatalf("identity.Init: %v", err)
	}

	certPEM, keyPEM, hostFP, err := identity.GenerateSelfSignedCert("test-host")
	if err != nil {
		t.Fatalf("GenerateSelfSignedCert: %v", err)
	}
	hostCert, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		t.Fatalf("X509KeyPair: %v", err)
	}
	if err := store.AddOrUpdatePeer(identity.PeerGrant{
		HostID:       "host_test",
		Label:        "Test Host",
		Fingerprint:  hostFP,
		CertPEM:      string(certPEM),
		Direction:    "inbound",
		Tenant:       "host_test",
		Capabilities: peerCaps,
	}); err != nil {
		t.Fatalf("AddOrUpdatePeer: %v", err)
	}

	d, err := New(store)
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	ln, err := tls.Listen("tcp", "127.0.0.1:0", store.ServerTLSConfig())
	if err != nil {
		t.Fatalf("tls.Listen: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	d.Scheduler.Start(ctx)
	go func() { _ = d.ServeListener(ctx, ln) }()

	client := &http.Client{
		Timeout: 10 * time.Second,
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{
				MinVersion:         tls.VersionTLS13,
				Certificates:       []tls.Certificate{hostCert},
				InsecureSkipVerify: true,
				VerifyPeerCertificate: func(rawCerts [][]byte, _ [][]*x509.Certificate) error {
					if len(rawCerts) == 0 || identity.FingerprintDER(rawCerts[0]) != store.FP {
						return errors.New("unexpected node fingerprint")
					}
					return nil
				},
			},
		},
	}

	cleanup := func() {
		cancel()
		_ = ln.Close()
		_ = d.Close()
	}
	return d, client, "https://" + ln.Addr().String(), cleanup
}

func TestHostUpdatePolicyAndSignatureEnforcement(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pubHex := hex.EncodeToString(pub)

	// 1. scoped-user refuses host-initiated updates by default (403).
	_, scopedClient, scopedBase, scopedCleanup := startUpdateTestDaemon(
		t,
		protocol.ProfileScopedUser,
		func(c *identity.Config) { c.UpdatePublicKey = pubHex },
		[]protocol.Capability{protocol.CapTelemetry, protocol.CapFSRead, protocol.CapSelfUpdate},
	)
	defer scopedCleanup()

	resp, err := scopedClient.Post(scopedBase+"/v1/update", "application/json", bytes.NewBufferString(`{"channel":"beta","dryRun":true}`))
	if err != nil {
		t.Fatalf("POST /v1/update (scoped-user): %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("scoped-user /v1/update status = %d, want 403", resp.StatusCode)
	}

	// 2. full-user with explicit allowHostUpdates=false refuses (403).
	disabled := false
	_, disClient, disBase, disCleanup := startUpdateTestDaemon(
		t,
		protocol.ProfileFullUser,
		func(c *identity.Config) {
			c.UpdatePublicKey = pubHex
			c.AllowHostUpdates = &disabled
		},
		[]protocol.Capability{protocol.CapTelemetry, protocol.CapDrain, protocol.CapSelfUpdate},
	)
	defer disCleanup()

	resp, err = disClient.Post(disBase+"/v1/update", "application/json", bytes.NewBufferString(`{"channel":"beta","dryRun":true}`))
	if err != nil {
		t.Fatalf("POST /v1/update (disabled): %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("disabled /v1/update status = %d, want 403", resp.StatusCode)
	}

	// 3. full-user rejects untrusted manifest URL (400) and bad Ed25519 signature (400).
	badManifestSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sm, _ := updater.SignManifest(updater.ManifestPayload{
			Channel:     "beta",
			Version:     "99.0.0-beta.1",
			WireVersion: 1,
			PublishedAt: time.Now().Unix(),
			Artifacts:   map[string]updater.Artifact{},
		}, priv)
		// Tamper with payload after signing.
		sm.Payload = []byte(`{"channel":"beta","version":"99.0.0-beta.2","wireVersion":1,"publishedAt":1,"artifacts":{}}`)
		_ = json.NewEncoder(w).Encode(sm)
	}))
	defer badManifestSrv.Close()

	manifestURL := badManifestSrv.URL + "/beta.json"
	d, client, baseURL, cleanup := startUpdateTestDaemon(
		t,
		protocol.ProfileFullUser,
		func(c *identity.Config) {
			c.UpdatePublicKey = pubHex
			c.UpdateManifestURL = manifestURL
		},
		[]protocol.Capability{protocol.CapTelemetry, protocol.CapDrain},
	)
	defer cleanup()
	d.updater.httpClient = badManifestSrv.Client()

	// Untrusted URL rejected.
	resp, err = client.Post(baseURL+"/v1/update", "application/json", bytes.NewBufferString(`{"manifestUrl":"https://evil.example/beta.json"}`))
	if err != nil {
		t.Fatalf("POST /v1/update (untrusted): %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("untrusted manifest URL status = %d, want 400", resp.StatusCode)
	}

	// Tampered signature rejected.
	resp, err = client.Post(baseURL+"/v1/update", "application/json", bytes.NewBufferString(`{"channel":"beta","dryRun":true}`))
	if err != nil {
		t.Fatalf("POST /v1/update (tampered): %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("tampered manifest status = %d, want 400", resp.StatusCode)
	}
}

func TestHostUpdateDryRunApplyAndRollback(t *testing.T) {
	origBuildVersion := BuildVersion
	BuildVersion = "26.12.14-beta.1"
	t.Cleanup(func() { BuildVersion = origBuildVersion })

	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pubHex := hex.EncodeToString(pub)

	fakeBin := []byte("#!/bin/sh\necho 'vorteo-worker 26.12.15-beta.99 (vorteo-node 26.12.15-beta.99)'\n")
	binSum := sha256.Sum256(fakeBin)
	plat := runtime.GOOS + "/" + runtime.GOARCH

	var srvURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/bin":
			_, _ = w.Write(fakeBin)
		case "/beta.json":
			sm, err := updater.SignManifest(updater.ManifestPayload{
				Channel:     "beta",
				Version:     "26.12.15-beta.99",
				WireVersion: 1,
				PublishedAt: time.Now().Unix(),
				Artifacts: map[string]updater.Artifact{
					plat: {
						URL:    srvURL + "/bin",
						SHA256: hex.EncodeToString(binSum[:]),
						Size:   int64(len(fakeBin)),
					},
				},
			}, priv)
			if err != nil {
				http.Error(w, err.Error(), 500)
				return
			}
			_ = json.NewEncoder(w).Encode(sm)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	srvURL = srv.URL

	// --- Case A: Dry-run then successful apply ---
	d, client, baseURL, cleanup := startUpdateTestDaemon(
		t,
		protocol.ProfileFullUser,
		func(c *identity.Config) {
			c.UpdatePublicKey = pubHex
			c.UpdateManifestURL = srvURL + "/beta.json"
		},
		[]protocol.Capability{protocol.CapTelemetry, protocol.CapDrain},
	)
	defer cleanup()

	// Seed an initial `current` symlink so rollback slot exists.
	oldBin := filepath.Join(d.Store.Root, "old-worker")
	if err := os.WriteFile(oldBin, []byte("old"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(oldBin, d.Store.Path("current")); err != nil {
		t.Fatal(err)
	}

	var restarted atomic.Int32
	d.updater.httpClient = srv.Client()
	d.updater.drainTimeout = 2 * time.Second
	d.updater.rollbackTTL = 2 * time.Second
	d.updater.restartFn = func() error {
		restarted.Add(1)
		return nil
	}
	d.updater.healthFn = func(context.Context) error { return nil }

	// Dry-run returns 200 update_available.
	resp, err := client.Post(baseURL+"/v1/update", "application/json", bytes.NewBufferString(`{"channel":"beta","dryRun":true}`))
	if err != nil {
		t.Fatalf("dry-run POST: %v", err)
	}
	var dryRes protocol.UpdateResponse
	if err := json.NewDecoder(resp.Body).Decode(&dryRes); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || dryRes.Status != "update_available" || dryRes.TargetVersion != "26.12.15-beta.99" {
		t.Fatalf("unexpected dry-run response (%d): %+v", resp.StatusCode, dryRes)
	}

	// Real update returns 202 applying, then transitions to applied.
	resp, err = client.Post(baseURL+"/v1/update", "application/json", bytes.NewBufferString(`{"channel":"beta"}`))
	if err != nil {
		t.Fatalf("apply POST: %v", err)
	}
	var applyRes protocol.UpdateResponse
	if err := json.NewDecoder(resp.Body).Decode(&applyRes); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusAccepted || !applyRes.Accepted || applyRes.Status != "applying" {
		t.Fatalf("unexpected apply response (%d): %+v", resp.StatusCode, applyRes)
	}

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		st, _ := d.updater.snapshot()
		if st == "applied" {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if st, lastErr := d.updater.snapshot(); st != "applied" || lastErr != "" {
		t.Fatalf("update state = %q (err=%q), want applied", st, lastErr)
	}
	if restarted.Load() != 1 {
		t.Fatalf("restarted = %d, want 1", restarted.Load())
	}

	// --- Case B: Health check failure triggers automatic rollback ---
	d2, client2, baseURL2, cleanup2 := startUpdateTestDaemon(
		t,
		protocol.ProfileFullUser,
		func(c *identity.Config) {
			c.UpdatePublicKey = pubHex
			c.UpdateManifestURL = srvURL + "/beta.json"
		},
		[]protocol.Capability{protocol.CapTelemetry, protocol.CapSelfUpdate},
	)
	defer cleanup2()

	oldBin2 := filepath.Join(d2.Store.Root, "old-worker-2")
	if err := os.WriteFile(oldBin2, []byte("old2"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(oldBin2, d2.Store.Path("current")); err != nil {
		t.Fatal(err)
	}

	d2.updater.httpClient = srv.Client()
	d2.updater.drainTimeout = 2 * time.Second
	d2.updater.rollbackTTL = 150 * time.Millisecond
	d2.updater.restartFn = func() error { return nil }
	d2.updater.healthFn = func(context.Context) error { return errors.New("simulated boot crash") }

	resp, err = client2.Post(baseURL2+"/v1/update", "application/json", bytes.NewBufferString(`{"channel":"beta"}`))
	if err != nil {
		t.Fatalf("rollback apply POST: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusAccepted {
		t.Fatalf("rollback apply status = %d, want 202", resp.StatusCode)
	}

	deadline = time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		st, _ := d2.updater.snapshot()
		if st == "rolled_back" || st == "failed" {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if st, _ := d2.updater.snapshot(); st != "rolled_back" {
		t.Fatalf("rollback update state = %q, want rolled_back", st)
	}
	targetAfterRollback, err := os.Readlink(d2.Store.Path("current"))
	if err != nil {
		t.Fatalf("readlink current: %v", err)
	}
	if targetAfterRollback != oldBin2 {
		t.Fatalf("current symlink after rollback = %q, want %q", targetAfterRollback, oldBin2)
	}
}
