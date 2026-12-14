package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"net/http"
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

	// Update config with actual ephemeral listen port so cmdDoctor --live dials it.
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

	// 1. Live probe passes against running daemon with matching identity & profile.
	health, err := probeLiveHealth(store, 3*time.Second)
	if err != nil {
		t.Fatalf("expected live probe to pass, got: %v", err)
	}
	if !health.OK || health.NodeID != cfg.NodeID || health.Fingerprint != store.FP || health.Profile != protocol.ProfileScopedUser {
		t.Fatalf("unexpected live health payload: %+v", health)
	}

	// 2. cmdDoctor --live with matching --expect-profile passes (even with 0 linked hosts).
	if err := cmdDoctor([]string{"--state", stateDir, "--live", "--expect-profile", "scoped-user"}); err != nil {
		t.Fatalf("expected cmdDoctor --live to pass, got: %v", err)
	}

	// 3. cmdDoctor --live with wrong --expect-profile fails non-zero.
	if err := cmdDoctor([]string{"--state", stateDir, "--live", "--expect-profile", "full-user"}); err == nil {
		t.Fatal("expected cmdDoctor --live to fail on profile mismatch")
	}

	// 4. Security check: node self-certificate MUST NOT access /v1/status or other operational routes.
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

	// 5. Stop daemon: cmdDoctor --live MUST fail non-zero!
	cancel()
	<-serveErr

	if _, err := probeLiveHealth(store, 1*time.Second); err == nil {
		t.Fatal("expected live probe to fail against stopped daemon")
	}
	if err := cmdDoctor([]string{"--state", stateDir, "--live", "--expect-profile", "scoped-user", "--timeout", "1s"}); err == nil {
		t.Fatal("expected cmdDoctor --live to fail non-zero against stopped daemon")
	}
	// Verify JSON encoding helper stays valid.
	b, _ := json.Marshal(health)
	if len(b) == 0 {
		t.Fatal("expected non-empty health JSON")
	}
}
