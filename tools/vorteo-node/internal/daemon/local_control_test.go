package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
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

	var onBattery, probeFails atomic.Bool
	var probes atomic.Int64
	d.Scheduler.SetPowerSourceFunc(func() sys.PowerStatus {
		probes.Add(1)
		if probeFails.Load() {
			return sys.PowerStatus{BatteryPercent: -1, Unknown: true}
		}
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

	// An unavailable Linux supply and a battery with only a capacity reading
	// both leave the scheduler unpaused, but neither establishes AC power.
	for _, sample := range []sys.PowerStatus{{BatteryPercent: -1}, st.Power} {
		if power := sample.NodePower(st.BatteryPaused); power.Source != "unknown" || power.BatteryPaused {
			t.Fatalf("inconclusive power sample reported a source or hold: %+v", power)
		}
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

	// The machine switches to battery and the maintenance tick sees it while the preference is
	// still off. Turning the preference on must then take effect on that stored reading: neither
	// the preference change nor a status poll probes the power source again.
	onBattery.Store(true)
	d.Scheduler.RefreshPowerPolicy()
	probesAtTick := probes.Load()
	resp, err = client.Post("http://unix/local/preferences", "application/json", bytes.NewBufferString(`{"pauseOnBattery":true}`))
	if err != nil {
		t.Fatalf("POST /local/preferences: %v", err)
	}
	resp.Body.Close()

	st = getStatus()
	if !st.PauseOnBattery || !st.BatteryPaused || !st.Power.OnBattery {
		t.Fatalf("expected pauseOnBattery=true and batteryPaused=true on battery, got %+v", st)
	}
	if power := st.Power.NodePower(st.BatteryPaused); power.Source != "battery" || !power.BatteryPaused {
		t.Fatalf("battery power and pause must still be reported: %+v", power)
	}
	if got := probes.Load(); got != probesAtTick {
		t.Fatalf("status polls must reuse the tick's power reading, but probed %d more time(s)", got-probesAtTick)
	}
	// Later power changes reach a status poll through the tick; this stands in for it.
	afterTick := func() LocalStatusResponse {
		d.Scheduler.RefreshPowerPolicy()
		return getStatus()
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

	// A failed or timed-out power probe must keep the battery pause, not read as AC power.
	probeFails.Store(true)
	st = afterTick()
	if !st.BatteryPaused || !st.Power.OnBattery || st.QueuedJobs != 1 || st.ActiveJobs != 0 {
		t.Fatalf("failed power probe released the battery pause: %+v", st)
	}
	if power := st.Power.NodePower(st.BatteryPaused); power.Source != "unknown" || !power.BatteryPaused || power.BatteryPercent != nil {
		t.Fatalf("stale power sample reported as current: %+v", power)
	}
	probeFails.Store(false)

	// Plug back into AC power: RefreshPowerPolicy dispatches the queued job automatically!
	onBattery.Store(false)
	st = afterTick()
	if st.BatteryPaused {
		t.Fatalf("expected batteryPaused=false after AC restored")
	}
	// Wait returns as soon as the job has new output, which for `echo` can be a moment before
	// its exit is recorded, so one call may truthfully answer "running". Keep waiting, from the
	// offset already read, until the job is over; a job that never finished would fail here.
	var waitResp protocol.ExecWaitResponse
	var logOffset int64
	for deadline := time.Now().Add(15 * time.Second); ; {
		waitResp, err = d.Scheduler.Wait(ctx, access.Peer.Tenant, protocol.ExecWaitRequest{
			JobID:      snap.JobID,
			TimeoutSec: 5,
			LogOffset:  logOffset,
		})
		if err != nil {
			t.Fatalf("wait after AC restored: %v", err)
		}
		logOffset = waitResp.NextLogOffset
		if state := waitResp.Job.State; state == protocol.JobSucceeded || state == protocol.JobFailed || state == protocol.JobCancelled {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("queued job did not finish after AC restored: still %s", waitResp.Job.State)
		}
	}
	if waitResp.Job.State != protocol.JobSucceeded {
		t.Fatalf("expected queued job to succeed after AC restored, got %s (%s)", waitResp.Job.State, waitResp.Job.Error)
	}

	// The private action must match identities, not just a count. Exercise real
	// process cancellation with an isolated sleeping job and a waiting successor.
	running, err := d.Scheduler.Submit(access, protocol.ExecStartRequest{Command: "sleep 15", Cwd: tmp})
	if err != nil {
		t.Fatal(err)
	}

	postCancel := func(id string, want int) {
		t.Helper()
		body, _ := json.Marshal(map[string][]string{"jobIds": {id}})
		res, err := client.Post("http://unix/local/cancel-running", "application/json", bytes.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != want {
			t.Fatalf("cancel status %d, want %d", res.StatusCode, want)
		}
	}
	postCancel(running.JobID, http.StatusConflict)
	d.Scheduler.SetLocalPaused(true)
	waiting, err := d.Scheduler.Submit(access, protocol.ExecStartRequest{Command: "echo queued", Cwd: tmp})
	if err != nil {
		t.Fatal(err)
	}
	postCancel(waiting.JobID, http.StatusConflict)
	postCancel(running.JobID, http.StatusOK)
	for deadline := time.Now().Add(5 * time.Second); ; {
		st = getStatus()
		if !st.CanCancelRunning || !st.LocalPaused || st.QueuedJobs != 1 {
			t.Fatalf("queue changed after cancellation: %+v", st)
		}
		if st.ActiveJobs == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("running process did not exit")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if st.Jobs[0].JobID != waiting.JobID {
		t.Fatal("cancelled the waiting job")
	}
	if _, err := d.Scheduler.Cancel(access.Peer.Tenant, waiting.JobID); err != nil {
		t.Fatal(err)
	}
	d.Scheduler.SetLocalPaused(false)

	// A status poll only re-applies policy to the reading the tick stored. Race polls that began
	// on AC against a tick that sees battery: the pause must hold and the stored reading must
	// stay battery, or queued jobs would start on battery.
	for i := 0; i < 200; i++ {
		onBattery.Store(false)
		d.Scheduler.RefreshPowerPolicy()
		onBattery.Store(true)
		polled := make(chan struct{})
		go func() {
			defer close(polled)
			for j := 0; j < 40; j++ {
				d.Scheduler.PowerPolicy()
			}
		}()
		d.Scheduler.RefreshPowerPolicy()
		<-polled
		if power, paused := d.Scheduler.PowerPolicy(); !power.OnBattery || !paused {
			t.Fatalf("iteration %d: a status poll undid the tick's battery reading (onBattery=%v paused=%v)", i, power.OnBattery, paused)
		}
	}
	onBattery.Store(false)
	d.Scheduler.RefreshPowerPolicy()

	if !getStatus().FollowHostRelease {
		t.Fatal("managed full-user Node should follow by default")
	}
	resp, err = client.Post("http://unix/local/preferences", "application/json", bytes.NewBufferString(`{"followHostRelease":false}`))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if getStatus().FollowHostRelease || !d.Store.Config().HostUpdatesAllowed() {
		t.Fatal("opting out must preserve permission for manual updates")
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

func TestLocalControlNicknameAndPeerConnectionStatus(t *testing.T) {
	tmp, err := os.MkdirTemp("/tmp", "vn-ctrl-peer-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(tmp) })

	stateDir := filepath.Join(tmp, "st")
	store, err := identity.Init(stateDir, identity.Config{
		Name:       "initial-host-name",
		Profile:    protocol.ProfileFullUser,
		AuditMode:  protocol.AuditModeBuffered,
		ListenAddr: "none",
	})
	if err != nil {
		t.Fatal(err)
	}
	peerStore, err := identity.Init(filepath.Join(tmp, "peer"), identity.Config{
		Name:       "peer-host",
		Profile:    protocol.ProfileFullUser,
		AuditMode:  protocol.AuditModeBuffered,
		ListenAddr: "none",
	})
	if err != nil {
		t.Fatal(err)
	}
	peerCertPEM, err := peerStore.CertPEM()
	if err != nil {
		t.Fatal(err)
	}
	peer := identity.PeerGrant{
		HostID:       "srv_host_1",
		Label:        "Primary Host",
		Fingerprint:  peerStore.FP,
		CertPEM:      string(peerCertPEM),
		Direction:    "inbound",
		Tenant:       "srv_host_1",
		Capabilities: []protocol.Capability{protocol.CapExec},
		LinkedAt:     time.Now().Unix(),
	}
	if err := store.AddOrUpdatePeer(peer); err != nil {
		t.Fatalf("AddOrUpdatePeer: %v", err)
	}

	d, err := New(store)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	sockPath := LocalControlSocketPath(stateDir)
	if err := d.StartLocalControl(ctx, sockPath); err != nil {
		t.Fatalf("StartLocalControl: %v", err)
	}
	client := unixHTTPClient(sockPath)

	getStatus := func() LocalStatusResponse {
		t.Helper()
		resp, err := client.Get("http://unix/local/status")
		if err != nil {
			t.Fatalf("GET /local/status: %v", err)
		}
		defer resp.Body.Close()
		var out LocalStatusResponse
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
			t.Fatalf("decode: %v", err)
		}
		return out
	}

	// Before any Host ping, peer is listed as waiting (connected=false, lastSeenAgoSec=-1).
	st := getStatus()
	if len(st.Peers) != 1 {
		t.Fatalf("expected 1 peer in local status, got %d", len(st.Peers))
	}
	if st.Peers[0].HostID != "srv_host_1" || st.Peers[0].Label != "Primary Host" || st.Peers[0].Connected || st.Peers[0].LastSeenAgoSec != -1 {
		t.Fatalf("unexpected initial peer status: %+v", st.Peers[0])
	}

	// Simulate an authenticated Host request through Handler() (same path as /v1/status and /v1/health).
	req := httptest.NewRequest(http.MethodGet, "/v1/health", nil)
	req = req.WithContext(context.WithValue(req.Context(), ctxKeyPeer{}, peer))
	rec := httptest.NewRecorder()
	d.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /v1/health code=%d body=%s", rec.Code, rec.Body.String())
	}

	st = getStatus()
	if !st.Peers[0].Connected || st.Peers[0].LastSeenAt == 0 || st.Peers[0].LastSeenAgoSec < 0 || st.Peers[0].LastSeenAgoSec > 5 {
		t.Fatalf("expected connected peer right after ping, got %+v", st.Peers[0])
	}

	// Simulate an older ping outside the connected window -> Connected=false with accurate elapsed seconds.
	d.peerSeenMu.Lock()
	d.peerLastSeen[peer.HostID] = time.Now().Add(-3 * time.Minute)
	d.peerSeenMu.Unlock()
	st = getStatus()
	if st.Peers[0].Connected || st.Peers[0].LastSeenAgoSec < 179 {
		t.Fatalf("expected idle peer after 3m, got %+v", st.Peers[0])
	}

	// Update Node nickname via POST /local/preferences.
	resp, err := client.Post("http://unix/local/preferences", "application/json", bytes.NewBufferString(`{"name":"  Studio Compute  "}`))
	if err != nil {
		t.Fatalf("POST /local/preferences name: %v", err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("POST /local/preferences name code=%d", resp.StatusCode)
	}
	resp.Body.Close()

	st = getStatus()
	if st.Name != "Studio Compute" {
		t.Fatalf("expected updated name 'Studio Compute', got %q", st.Name)
	}
	reopened, err := identity.Open(stateDir)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	if reopened.Config().Name != "Studio Compute" {
		t.Fatalf("expected persisted name 'Studio Compute', got %q", reopened.Config().Name)
	}

	// Invalid names must be rejected with HTTP 400.
	for _, bad := range []string{`{"name":"   "}`, `{"name":"bad\nname"}`, `{"name":"` + strings.Repeat("a", 65) + `"}`} {
		resp, err := client.Post("http://unix/local/preferences", "application/json", bytes.NewBufferString(bad))
		if err != nil {
			t.Fatalf("POST bad name: %v", err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("expected 400 for %s, got %d", bad, resp.StatusCode)
		}
	}
}
