package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/profile"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/sys"
)

func unixHTTPClient(sockPath string) *http.Client {
	return &http.Client{
		Timeout: 5 * time.Second,
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(ctx, "unix", sockPath)
			},
		},
	}
}

func TestLocalControlSocketPauseAndBatteryPolicy(t *testing.T) {
	// Use a short /tmp dir to stay well under macOS 104-byte sun_path limit.
	tmp, err := os.MkdirTemp("/tmp", "vn-ctrl-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(tmp) })

	stateDir := filepath.Join(tmp, "st")
	store, err := identity.Init(stateDir, identity.Config{
		Name:       "test-worker",
		Profile:    protocol.ProfileFullUser,
		AuditMode:  protocol.AuditModeBuffered,
		ListenAddr: "none",
	})
	if err != nil {
		t.Fatal(err)
	}
	d, err := New(store)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()

	var onBattery atomic.Bool
	d.Scheduler.SetPowerSourceFunc(func() sys.PowerStatus {
		return sys.PowerStatus{
			HasBattery:     true,
			OnBattery:      onBattery.Load(),
			BatteryPercent: 64,
		}
	})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	sockPath := LocalControlSocketPath(stateDir)
	if err := d.StartLocalControl(ctx, sockPath); err != nil {
		t.Fatalf("StartLocalControl failed: %v", err)
	}

	// Verify 0600 permissions on control.sock
	info, err := os.Stat(sockPath)
	if err != nil {
		t.Fatalf("stat control.sock: %v", err)
	}
	if perm := info.Mode().Perm(); perm != 0600 {
		t.Fatalf("control.sock perms = %o, want 0600", perm)
	}

	client := unixHTTPClient(sockPath)

	getStatus := func() LocalStatusResponse {
		t.Helper()
		resp, err := client.Get("http://unix/local/status")
		if err != nil {
			t.Fatalf("GET /local/status: %v", err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("GET /local/status code=%d", resp.StatusCode)
		}
		var out LocalStatusResponse
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
			t.Fatalf("decode status: %v", err)
		}
		return out
	}

	st := getStatus()
	if !st.OK || st.Draining || st.LocalPaused || st.BatteryPaused || st.PauseOnBattery || st.Power.BatteryPercent != 64 {
		t.Fatalf("unexpected initial status: %+v", st)
	}

	// Toggle manual local pause ON via POST /local/pause
	resp, err := client.Post("http://unix/local/pause", "application/json", bytes.NewBufferString(`{"paused":true}`))
	if err != nil {
		t.Fatalf("POST /local/pause: %v", err)
	}
	resp.Body.Close()
	if st = getStatus(); !st.LocalPaused || st.Draining {
		t.Fatalf("expected localPaused=true draining=false after local pause, got %+v", st)
	}

	// Remote Host calling SetDraining(false) MUST NOT clear a local owner pause.
	d.Scheduler.SetDraining(false)
	if st = getStatus(); !st.LocalPaused {
		t.Fatalf("remote SetDraining(false) cleared localPaused: %+v", st)
	}

	// Remote Host calling SetDraining(true) tracks separately from localPaused.
	d.Scheduler.SetDraining(true)
	if st = getStatus(); !st.LocalPaused || !st.Draining {
		t.Fatalf("expected both localPaused and draining true, got %+v", st)
	}
	d.Scheduler.SetDraining(false)

	// Resume local pause via control socket
	resp, err = client.Post("http://unix/local/pause", "application/json", bytes.NewBufferString(`{"paused":false}`))
	if err != nil {
		t.Fatalf("POST /local/pause resume: %v", err)
	}
	resp.Body.Close()
	if st = getStatus(); st.LocalPaused || st.Draining {
		t.Fatalf("expected localPaused=false draining=false after local resume, got %+v", st)
	}

	// Enable pauseOnBattery and simulate switching to battery power
	onBattery.Store(true)
	resp, err = client.Post("http://unix/local/preferences", "application/json", bytes.NewBufferString(`{"pauseOnBattery":true}`))
	if err != nil {
		t.Fatalf("POST /local/preferences: %v", err)
	}
	resp.Body.Close()

	st = getStatus()
	if !st.PauseOnBattery || !st.BatteryPaused || !st.Power.OnBattery {
		t.Fatalf("expected pauseOnBattery=true and batteryPaused=true on battery, got %+v", st)
	}
	// Verify preference persisted in config.json
	reopened, err := identity.Open(stateDir)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	if !reopened.Config().PauseOnBattery {
		t.Fatalf("expected pauseOnBattery persisted in config.json")
	}

	// Submit a job while battery-paused: it must remain queued (not dispatched!)
	access := profile.AccessContext{
		Profile:     protocol.ProfileFullUser,
		DefaultRoot: tmp,
		Peer: identity.PeerGrant{
			HostID:       "host_test",
			Tenant:       "host_test",
			Capabilities: []protocol.Capability{protocol.CapExec},
		},
	}
	snap, err := d.Scheduler.Submit(access, protocol.ExecStartRequest{
		Command: "echo battery-ok",
		Cwd:     tmp,
	})
	if err != nil {
		t.Fatalf("submit while battery-paused: %v", err)
	}
	time.Sleep(150 * time.Millisecond)
	st = getStatus()
	if st.QueuedJobs != 1 || st.ActiveJobs != 0 {
		t.Fatalf("expected job to stay queued while on battery, got active=%d queued=%d", st.ActiveJobs, st.QueuedJobs)
	}

	// Plug back into AC power: RefreshPowerPolicy dispatches the queued job automatically!
	onBattery.Store(false)
	st = getStatus()
	if st.BatteryPaused {
		t.Fatalf("expected batteryPaused=false after AC restored")
	}
	waitResp, err := d.Scheduler.Wait(ctx, access.Peer.Tenant, protocol.ExecWaitRequest{
		JobID:      snap.JobID,
		TimeoutSec: 5,
	})
	if err != nil {
		t.Fatalf("wait after AC restored: %v", err)
	}
	if waitResp.Job.State != protocol.JobSucceeded {
		t.Fatalf("expected queued job to succeed after AC restored, got %s (%s)", waitResp.Job.State, waitResp.Job.Error)
	}

	// Verify keepAwakeOnAC defaults false, persists true, and turns back off cleanly.
	if st.KeepAwakeOnAC {
		t.Fatalf("expected keepAwakeOnAC default false")
	}
	resp, err = client.Post("http://unix/local/preferences", "application/json", bytes.NewBufferString(`{"keepAwakeOnAC":true}`))
	if err != nil {
		t.Fatalf("POST /local/preferences keepAwakeOnAC=true: %v", err)
	}
	resp.Body.Close()
	if st = getStatus(); !st.KeepAwakeOnAC {
		t.Fatalf("expected keepAwakeOnAC=true, got %+v", st)
	}
	resp, err = client.Post("http://unix/local/preferences", "application/json", bytes.NewBufferString(`{"keepAwakeOnAC":false}`))
	if err != nil {
		t.Fatalf("POST /local/preferences keepAwakeOnAC=false: %v", err)
	}
	resp.Body.Close()
	if st = getStatus(); st.KeepAwakeOnAC || st.AwakeAssertionActive {
		t.Fatalf("expected keepAwakeOnAC=false and assertion released, got %+v", st)
	}
}
