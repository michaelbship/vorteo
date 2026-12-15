package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadVorteoIconPixmap(t *testing.T) {
	pixmaps, err := LoadVorteoIconPixmap()
	if err != nil {
		t.Fatalf("LoadVorteoIconPixmap: %v", err)
	}
	if len(pixmaps) != 1 {
		t.Fatalf("expected 1 pixmap, got %d", len(pixmaps))
	}
	pm := pixmaps[0]
	if pm.Width != 32 || pm.Height != 32 {
		t.Fatalf("expected 32x32, got %dx%d", pm.Width, pm.Height)
	}
	if len(pm.Data) != 32*32*4 {
		t.Fatalf("expected %d ARGB bytes, got %d", 32*32*4, len(pm.Data))
	}
	var nonZeroAlpha int
	for i := 0; i < len(pm.Data); i += 4 {
		if pm.Data[i] > 0 {
			nonZeroAlpha++
		}
	}
	if nonZeroAlpha == 0 {
		t.Fatalf("expected non-transparent pixels in embedded Vorteo icon")
	}
}

func TestAutostartDesktopEntryRoundTrip(t *testing.T) {
	cfg := t.TempDir()
	if IsTrayAutostartEnabled(cfg) {
		t.Fatalf("expected autostart disabled before creation")
	}
	if err := SetTrayAutostart(cfg, "/home/u/.vorteo-node/tray/vorteo-node-tray", "/home/u/.vorteo-node", true); err != nil {
		t.Fatalf("SetTrayAutostart(true): %v", err)
	}
	if !IsTrayAutostartEnabled(cfg) {
		t.Fatalf("expected autostart enabled after write")
	}
	if err := SetTrayAutostart(cfg, "", "", false); err != nil {
		t.Fatalf("SetTrayAutostart(false): %v", err)
	}
	if IsTrayAutostartEnabled(cfg) {
		t.Fatalf("expected autostart disabled after removal")
	}
}

func TestBuildMenuLayoutAndFormatting(t *testing.T) {
	snap := TraySnapshot{
		Status: &LocalStatusResponse{
			OK:             true,
			Name:           "Build Box",
			Version:        "26.12.15",
			Profile:        "full-user",
			Endpoint:       "buildbox.tailnet.ts.net:9443",
			LocalPaused:    true,
			PauseOnBattery: true,
			Power:          PowerStatus{HasBattery: true, OnBattery: false, BatteryPercent: 85},
			ActiveJobs:     1,
			QueuedJobs:     2,
			CPUCores:       16,
			Load1:          3.45,
			Load5:          2.10,
			TotalMemoryMiB: 65536,
			FreeMemoryMiB:  49152,
			DiskFreeBytes:  500 << 30,
			Peers: []LocalPeerSummary{
				{HostID: "h1", Label: "Home M2", Connected: true, LastSeenAt: 100, LastSeenAgoSec: 12},
			},
		},
		SystemdAutoStart: true,
		TrayAutoStart:    true,
	}
	layout := BuildMenuLayout(snap)
	if len(layout.Children) < 13 {
		t.Fatalf("expected rich menu tree, got %d items", len(layout.Children))
	}
	if got := snap.Status.Hostname(); got != "buildbox.tailnet.ts.net" {
		t.Fatalf("Hostname() = %q, want the endpoint host without its port", got)
	}
	// A daemon that predates the Host connection fields sends no peers.
	snap.Status.Peers = nil
	if line := FormatHostLine(snap); line == "" {
		t.Fatalf("host line must render without peers")
	}
	snap.Status.Peers = []LocalPeerSummary{
		{HostID: "h1", Label: "Home M2", Connected: true, LastSeenAt: 100, LastSeenAgoSec: 12},
	}
	header := FormatTrayHeader(snap)
	if !strings.Contains(header, "Build Box") || !strings.Contains(header, "Paused") {
		t.Fatalf("unexpected header: %q", header)
	}
	hostLine := FormatHostLine(snap)
	if !strings.Contains(hostLine, "Home M2") || !strings.Contains(hostLine, "12s ago") {
		t.Fatalf("unexpected host line: %q", hostLine)
	}
}

func TestLocalControlClientUnixSocket(t *testing.T) {
	stateDir, err := os.MkdirTemp("/tmp", "vnt-*")
	if err != nil {
		t.Fatalf("MkdirTemp: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(stateDir) })
	sock := filepath.Join(stateDir, "control.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatalf("listen unix: %v", err)
	}
	defer ln.Close()

	paused := false
	mux := http.NewServeMux()
	mux.HandleFunc("/local/status", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(LocalStatusResponse{
			OK:          true,
			Name:        "Linux Box",
			Version:     "26.12.15",
			LocalPaused: paused,
		})
	})
	// Mirrors the daemon contract: one endpoint, JSON body required, 400 without it.
	mux.HandleFunc("POST /local/pause", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Paused *bool `json:"paused"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Paused == nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		paused = *req.Paused
		w.WriteHeader(http.StatusOK)
	})
	srv := &http.Server{Handler: mux}
	go func() { _ = srv.Serve(ln) }()
	defer srv.Close()

	client := NewLocalControlClient(stateDir)
	ctx := context.Background()
	st, err := client.Status(ctx)
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	if st.Name != "Linux Box" || st.LocalPaused {
		t.Fatalf("unexpected initial status: %+v", st)
	}
	if err := client.SetPaused(ctx, true); err != nil {
		t.Fatalf("SetPaused(true): %v", err)
	}
	st2, err := client.Status(ctx)
	if err != nil {
		t.Fatalf("Status after pause: %v", err)
	}
	if !st2.LocalPaused {
		t.Fatalf("expected LocalPaused=true after SetPaused(true)")
	}
	if err := client.SetPaused(ctx, false); err != nil {
		t.Fatalf("SetPaused(false): %v", err)
	}
	if st3, err := client.Status(ctx); err != nil || st3.LocalPaused {
		t.Fatalf("expected LocalPaused=false after SetPaused(false), got %+v err=%v", st3, err)
	}
}
