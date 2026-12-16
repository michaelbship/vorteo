package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/godbus/dbus/v5"
)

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

// A click must never stop or restart a Node with jobs running unless the user said yes, and on
// a desktop where nothing can be asked the answer is no.
func TestRestartAndQuitNeverOrphanJobsUnconfirmed(t *testing.T) {
	busy := TraySnapshot{Status: &LocalStatusResponse{ActiveJobs: 2}}
	idle := TraySnapshot{Status: &LocalStatusResponse{}}
	asked := 0
	say := func(answer bool) func(int) bool {
		return func(int) bool { asked++; return answer }
	}
	if !restartAllowed(idle, say(false)) || asked != 0 {
		t.Fatalf("an idle Node restarts without a question (asked %d)", asked)
	}
	if restartAllowed(busy, say(false)) {
		t.Fatalf("restart with jobs running went ahead on a no")
	}
	if !restartAllowed(busy, say(true)) {
		t.Fatalf("restart with jobs running refused an explicit yes")
	}
	// A queue may have changed between a panel refresh and confirmation.
	queued := TraySnapshot{Status: &LocalStatusResponse{QueuedJobs: 2}}
	if restartAllowed(queued, say(false)) {
		t.Fatal("restart discarded unconfirmed queued work")
	}
	action := panelAction{Action: "restart", ConfirmedJobs: &jobCounts{Queued: 2}}
	if !confirmedStop(action, queued.Status) || confirmedStop(action, busy.Status) || confirmedStop(panelAction{Action: "quit"}, idle.Status) {
		t.Fatal("a stop requires confirmation for the current running and queued counts")
	}
	queued.Status.UpdateState = "applying"
	if confirmedStop(action, queued.Status) {
		t.Fatal("interrupted an update")
	}
	// No zenity or kdialog on PATH: nothing can be asked, so the answer is no.
	t.Setenv("PATH", t.TempDir())
	if HasDialogHelper() || ConfirmRestartWithJobs(2) || ConfirmQuit(2) {
		t.Fatalf("without a dialog helper a confirmation must fail closed")
	}
	if !QuitTrayOnly(HasDialogHelper()) {
		t.Fatalf("without a dialog helper Quit must leave the Node running")
	}
}

func TestWatcherReRegistrationAndUnitName(t *testing.T) {
	appeared := &dbus.Signal{Name: "org.freedesktop.DBus.NameOwnerChanged", Body: []interface{}{watcherService, "", ":1.42"}}
	vanished := &dbus.Signal{Name: "org.freedesktop.DBus.NameOwnerChanged", Body: []interface{}{watcherService, ":1.42", ""}}
	if !watcherAppeared(appeared) || watcherAppeared(vanished) || watcherAppeared(nil) {
		t.Fatalf("the item must register again exactly when the tray host gains an owner")
	}
	t.Setenv("VORTEO_NODE_SERVICE_LABEL", "vorteo-node-test")
	if unit, err := systemdUnitName(); err != nil || unit != "vorteo-node-test.service" {
		t.Fatalf("unit = %q, %v", unit, err)
	}
	t.Setenv("VORTEO_NODE_SERVICE_LABEL", "bad label; rm -rf")
	if _, err := systemdUnitName(); err == nil {
		t.Fatalf("an invalid service label must be refused, not replaced by the default unit")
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
