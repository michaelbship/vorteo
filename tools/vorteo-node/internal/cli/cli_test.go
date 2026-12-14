package cli

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/daemon"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

func TestDoctorLiveProbeAndSelfCertIsolation(t *testing.T) {
	tmp := t.TempDir()
	stateDir := filepath.Join(tmp, "state")
	workRoot := filepath.Join(tmp, "work")

	store, err := identity.Init(stateDir, identity.Config{
		Name:         "test-worker",
		Profile:      protocol.ProfileScopedUser,
		AllowedRoots: []string{workRoot},
		ListenAddr:   "127.0.0.1:0",
	})
	if err != nil {
		t.Fatalf("init store: %v", err)
	}

	d, err := daemon.New(store)
	if err != nil {
		t.Fatalf("new daemon: %v", err)
	}
	defer d.Close()

	ln, err := tls.Listen("tcp", "127.0.0.1:0", store.ServerTLSConfig())
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	listenAddr := ln.Addr().String()

	cfg := store.Config()
	cfg.ListenAddr = listenAddr
	if err := identity.SaveJSON(store.Path("config.json"), cfg); err != nil {
		t.Fatalf("save config: %v", err)
	}
	store, err = identity.Open(stateDir)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	serveErr := make(chan error, 1)
	go func() {
		serveErr <- d.ServeListener(ctx, ln)
	}()

	health, err := probeLiveHealth(store, 3*time.Second)
	if err != nil {
		t.Fatalf("expected live probe to pass, got: %v", err)
	}
	if !health.OK || health.NodeID != cfg.NodeID || health.Fingerprint != store.FP || health.Profile != protocol.ProfileScopedUser {
		t.Fatalf("unexpected live health payload: %+v", health)
	}

	if err := cmdDoctor([]string{"--state", stateDir, "--live", "--expect-profile", "scoped-user"}); err != nil {
		t.Fatalf("expected cmdDoctor --live to pass, got: %v", err)
	}
	if err := cmdDoctor([]string{"--state", stateDir, "--live", "--expect-profile", "full-user"}); err == nil {
		t.Fatal("expected cmdDoctor --live to fail on profile mismatch")
	}

	certPEM, err := store.CertPEM()
	if err != nil {
		t.Fatalf("cert pem: %v", err)
	}
	tlsCfg, err := store.ClientTLSConfig(store.FP, certPEM)
	if err != nil {
		t.Fatalf("client tls: %v", err)
	}
	client := &http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{TLSClientConfig: tlsCfg}}
	resp, err := client.Get("https://" + listenAddr + "/v1/status")
	if err != nil {
		t.Fatalf("request /v1/status: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected self-cert /v1/status to be forbidden (403), got %d", resp.StatusCode)
	}

	cancel()
	<-serveErr

	if _, err := probeLiveHealth(store, 1*time.Second); err == nil {
		t.Fatal("expected live probe to fail against stopped daemon")
	}
	if err := cmdDoctor([]string{"--state", stateDir, "--live", "--expect-profile", "scoped-user", "--timeout", "1s"}); err == nil {
		t.Fatal("expected cmdDoctor --live to fail non-zero against stopped daemon")
	}
	b, _ := json.Marshal(health)
	if len(b) == 0 {
		t.Fatal("expected non-empty health JSON")
	}
}

func TestInstallDemoFreshInPlaceUpgradeAndAgentMode(t *testing.T) {
	// 1. --demo succeeds without touching any files.
	if err := Run([]string{"install", "--demo"}); err != nil {
		t.Fatalf("install --demo failed: %v", err)
	}

	tmp := t.TempDir()
	stateDir := filepath.Join(tmp, "worker-state")

	// 2. --non-interactive without --yes returns exit code 3 with agent questions.
	err := Run([]string{"install", "--state", stateDir, "--non-interactive", "--no-service"})
	var exitErr *ExitError
	if !errors.As(err, &exitErr) || exitErr.Code != 3 {
		t.Fatalf("expected ExitError(3) in --non-interactive mode, got %v", err)
	}
	if _, statErr := os.Stat(filepath.Join(stateDir, "config.json")); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatal("non-interactive question exit must not create state files")
	}

	// 3. Fresh install --yes --no-service creates identity & config.
	if err := Run([]string{
		"install",
		"--state", stateDir,
		"--name", "m5-test",
		"--profile", "full-user",
		"--governor", "none",
		"--min-free-disk", "25G",
		"--yes",
		"--no-service",
	}); err != nil {
		t.Fatalf("fresh install failed: %v", err)
	}
	store1, err := identity.Open(stateDir)
	if err != nil {
		t.Fatalf("open freshly installed store: %v", err)
	}
	origNodeID := store1.Config().NodeID
	origFP := store1.FP
	if store1.Config().MinFreeDiskBytes != 25<<30 {
		t.Fatalf("expected 25G min-free-disk, got %d", store1.Config().MinFreeDiskBytes)
	}

	// 4. In-place upgrade preserves nodeId + fingerprint while updating governor config.
	if err := Run([]string{
		"upgrade",
		"--state", stateDir,
		"--governor", "steward",
		"--yes",
		"--no-service",
	}); err != nil {
		t.Fatalf("in-place upgrade failed: %v", err)
	}
	store2, err := identity.Open(stateDir)
	if err != nil {
		t.Fatalf("reopen upgraded store: %v", err)
	}
	if store2.Config().NodeID != origNodeID || store2.FP != origFP {
		t.Fatalf("in-place upgrade changed identity! before=(%s,%s) after=(%s,%s)", origNodeID, origFP, store2.Config().NodeID, store2.FP)
	}
	if store2.Config().Governor != "steward" {
		t.Fatalf("expected upgraded governor=steward, got %q", store2.Config().Governor)
	}

	// 5. multi-tenant-system is rejected cleanly in init.
	if err := Run([]string{"init", "--state", filepath.Join(tmp, "mt"), "--profile", "multi-tenant-system"}); err == nil {
		t.Fatal("expected init to reject removed multi-tenant-system profile")
	}
}
