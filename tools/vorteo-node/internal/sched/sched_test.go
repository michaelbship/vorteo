package sched

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/audit"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/ledger"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/profile"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/sys"
)

func TestDRFOrderingUrgentAndPressureSocket(t *testing.T) {
	root := filepath.Join(t.TempDir(), "node")
	store, err := identity.Init(root, identity.Config{
		Name:          "studio-test",
		Profile:       protocol.ProfileFullUser,
		MaxMemoryMiB:  4096,
		ReservedOSMiB: 512,
	})
	if err != nil {
		t.Fatal(err)
	}
	// Register 3 friends with equal 1/3 share.
	for _, name := range []string{"aubrey", "michael", "christian"} {
		certPEM, _, fp, err := identity.GenerateSelfSignedCert(name)
		if err != nil {
			t.Fatal(err)
		}
		if err := store.AddOrUpdatePeer(identity.PeerGrant{
			HostID:       "srv_" + name,
			Label:        name,
			Fingerprint:  fp,
			CertPEM:      string(certPEM),
			Tenant:       name,
			Capabilities: []protocol.Capability{protocol.CapExec},
			ShareWeight:  1.0,
		}); err != nil {
			t.Fatal(err)
		}
	}

	led, err := ledger.Open(store.Path("jobs"))
	if err != nil {
		t.Fatal(err)
	}
	defer led.Close()
	aud, err := audit.Open(store.Path("audit"), store.Config().NodeID, store.FP, store.Key, protocol.AuditModeBuffered)
	if err != nil {
		t.Fatal(err)
	}
	defer aud.Close()

	sc, err := New(store.Path("jobs"), store, led, aud)
	if err != nil {
		t.Fatal(err)
	}
	defer sc.Stop()

	// Charge heavy prior usage to aubrey so michael wins next fair-share slot.
	if err := led.Charge("aubrey", 500, 100, 0, 10); err != nil {
		t.Fatal(err)
	}
	if err := led.Charge("michael", 10, 2, 0, 1); err != nil {
		t.Fatal(err)
	}

	// Verify pickNextQueuedLocked picks michael (lowest usage/share) over aubrey,
	// unless christian submits an Urgent job (which jumps ahead at 2x cost).
	sc.mu.Lock()
	sc.queue = []*jobEntry{
		{snap: protocol.JobSnapshot{JobID: "j_aubrey", Tenant: "aubrey", MemoryMiB: 512, Priority: protocol.PriorityNormal, CreatedAt: 1}},
		{snap: protocol.JobSnapshot{JobID: "j_michael", Tenant: "michael", MemoryMiB: 512, Priority: protocol.PriorityNormal, CreatedAt: 2}},
	}
	idx, _ := sc.pickNextQueuedLocked(2048)
	if idx != 1 {
		sc.mu.Unlock()
		t.Fatalf("expected least-used michael (idx 1) to win over aubrey, got idx=%d", idx)
	}

	// Add an urgent job from aubrey; urgent jumps ahead.
	sc.queue = append(sc.queue, &jobEntry{
		snap: protocol.JobSnapshot{JobID: "j_aubrey_urgent", Tenant: "aubrey", MemoryMiB: 512, Priority: protocol.PriorityUrgent, CreatedAt: 3},
	})
	idx, _ = sc.pickNextQueuedLocked(2048)
	if idx != 2 {
		sc.mu.Unlock()
		t.Fatalf("expected urgent job (idx 2) to jump ahead, got idx=%d", idx)
	}
	sc.queue = nil
	sc.mu.Unlock()

	// Verify decoupled Unix socket pressure & external GPU charge hook (for oMLX).
	sockPath := filepath.Join(os.TempDir(), "vorteo-pressure-test-"+store.Config().NodeID+".sock")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if err := sc.StartPressureHook(ctx, sockPath); err != nil {
		t.Fatalf("StartPressureHook: %v", err)
	}
	defer os.Remove(sockPath)

	unixClient := &http.Client{
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return net.Dial("unix", sockPath)
			},
		},
		Timeout: 5 * time.Second,
	}

	resMem := int64(2048)
	pBody, _ := json.Marshal(PressureUpdate{
		Source:         "omlx",
		Level:          protocol.PressureDegraded,
		ReservedMemMiB: &resMem,
	})
	resp, err := unixClient.Post("http://unix/v1/pressure", "application/json", bytes.NewReader(pBody))
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("POST /v1/pressure failed: err=%v", err)
	}
	var st PressureState
	_ = json.NewDecoder(resp.Body).Decode(&st)
	resp.Body.Close()
	if st.LadderRung != 1 || st.ReservedMemMiB < 2048 {
		t.Fatalf("unexpected pressure state: %+v", st)
	}

	// Charge external GPU-seconds for christian over the hook.
	cBody, _ := json.Marshal(ExternalCharge{
		Source:        "omlx",
		Tenant:        "christian",
		DominantUnits: 42.5,
		GPUSec:        42.5,
	})
	resp2, err := unixClient.Post("http://unix/v1/charge", "application/json", bytes.NewReader(cBody))
	if err != nil || resp2.StatusCode != http.StatusNoContent {
		t.Fatalf("POST /v1/charge failed: err=%v", err)
	}
	resp2.Body.Close()
	if got := led.Usage("christian"); got < 42.0 {
		t.Fatalf("expected external GPU charge reflected in ledger, got %f", got)
	}

	// Verify real job submission + process execution + idempotency key deduplication.
	workDir := t.TempDir()
	peers := store.ActivePeers()
	access, err := profile.Resolve(store.Config(), peers[0])
	if err != nil {
		t.Fatal(err)
	}
	j1, err := sc.Submit(access, protocol.ExecStartRequest{
		IdempotencyKey: "render-shot-01",
		Command:        "echo ok",
		Cwd:            workDir,
		MemoryMiB:      256,
	})
	if err != nil {
		t.Fatalf("Submit failed: %v", err)
	}
	j2, err := sc.Submit(access, protocol.ExecStartRequest{
		IdempotencyKey: "render-shot-01",
		Command:        "echo ok",
		Cwd:            workDir,
		MemoryMiB:      256,
	})
	if err != nil || j2.JobID != j1.JobID {
		t.Fatalf("expected idempotent dedup, got j1=%s j2=%s err=%v", j1.JobID, j2.JobID, err)
	}
	wResp, err := sc.Wait(context.Background(), access.Peer.Tenant, protocol.ExecWaitRequest{JobID: j1.JobID, TimeoutSec: 10})
	if err != nil || (wResp.Job.State != protocol.JobSucceeded && wResp.Job.State != protocol.JobRunning) {
		t.Fatalf("unexpected wait result: %+v err=%v", wResp, err)
	}
}

func TestSchedCancelTimeoutRaceIdempotencyLogCapDRFAndStepDown(t *testing.T) {
	root := filepath.Join(t.TempDir(), "node")
	store, err := identity.Init(root, identity.Config{
		Name:          "sched-harden",
		Profile:       protocol.ProfileFullUser,
		MaxMemoryMiB:  4096,
		ReservedOSMiB: 512,
	})
	if err != nil {
		t.Fatal(err)
	}
	certPEM, _, fp, err := identity.GenerateSelfSignedCert("t1")
	if err != nil {
		t.Fatal(err)
	}
	if err := store.AddOrUpdatePeer(identity.PeerGrant{
		HostID:       "srv_t1",
		Label:        "t1",
		Fingerprint:  fp,
		CertPEM:      string(certPEM),
		Tenant:       "t1",
		Capabilities: []protocol.Capability{protocol.CapExec},
		ShareWeight:  1.0,
	}); err != nil {
		t.Fatal(err)
	}

	led, err := ledger.Open(store.Path("jobs"))
	if err != nil {
		t.Fatal(err)
	}
	defer led.Close()
	aud, err := audit.Open(store.Path("audit"), store.Config().NodeID, store.FP, store.Key, protocol.AuditModeBuffered)
	if err != nil {
		t.Fatal(err)
	}
	defer aud.Close()

	sc, err := New(store.Path("jobs"), store, led, aud)
	if err != nil {
		t.Fatal(err)
	}
	defer sc.Stop()
	sc.maxLogBytes = 256 // small log cap for fast test

	access, err := profile.Resolve(store.Config(), store.ActivePeers()[0])
	if err != nil {
		t.Fatal(err)
	}
	workDir := t.TempDir()

	// 1. NUL byte in Env value rejected.
	if _, err := sc.Submit(access, protocol.ExecStartRequest{
		Command: "echo hi",
		Cwd:     workDir,
		Env:     map[string]string{"BAD": "abc\x00def"},
	}); err == nil {
		t.Fatal("expected NUL byte in Env value to be rejected")
	}

	// 2. Multi-tenant env strips dangerous loader vars and uses safe fixed PATH.
	mtEnv := buildJobEnv(protocol.ProfileMultiTenantSystem, &sys.OSUserInfo{
		Username: "tenant1", HomeDir: "/home/tenant1",
	}, map[string]string{
		"LD_PRELOAD":            "/tmp/evil.so",
		"DYLD_INSERT_LIBRARIES": "/tmp/evil.dylib",
		"BASH_ENV":              "/tmp/evil.sh",
		"SAFE_VAR":              "ok",
	})
	envMap := make(map[string]string)
	for _, kv := range mtEnv {
		if k, v, ok := strings.Cut(kv, "="); ok {
			envMap[k] = v
		}
	}
	if _, found := envMap["LD_PRELOAD"]; found {
		t.Fatal("LD_PRELOAD should be stripped in multi-tenant-system")
	}
	if _, found := envMap["DYLD_INSERT_LIBRARIES"]; found {
		t.Fatal("DYLD_INSERT_LIBRARIES should be stripped in multi-tenant-system")
	}
	if _, found := envMap["BASH_ENV"]; found {
		t.Fatal("BASH_ENV should be stripped in multi-tenant-system")
	}
	if envMap["PATH"] != safeDefaultPath || envMap["SAFE_VAR"] != "ok" {
		t.Fatalf("unexpected multi-tenant env: %+v", envMap)
	}

	// 3. Sub-5s short job MUST record non-zero DRF usage on completion + respect log cap!
	beforeUsage := led.Usage("t1")
	shortJob, err := sc.Submit(access, protocol.ExecStartRequest{
		Command:   "python3 -c 'print(\"X\" * 2000)' || awk 'BEGIN{for(i=0;i<2000;i++) printf \"X\"}'",
		Cwd:       workDir,
		MemoryMiB: 256,
	})
	if err != nil {
		t.Fatalf("short job Submit: %v", err)
	}
	var wShort protocol.ExecWaitResponse
	for i := 0; i < 20; i++ {
		wShort, err = sc.Wait(context.Background(), "t1", protocol.ExecWaitRequest{JobID: shortJob.JobID, LogOffset: wShort.NextLogOffset, TimeoutSec: 5})
		if err != nil {
			t.Fatal(err)
		}
		if wShort.Job.State == protocol.JobSucceeded || wShort.Job.State == protocol.JobFailed {
			break
		}
	}
	if wShort.Job.State != protocol.JobSucceeded {
		t.Fatalf("expected short job succeeded, got %+v", wShort.Job)
	}
	if led.Usage("t1") <= beforeUsage {
		t.Fatalf("expected sub-5s job to bill DRF usage in finishJob, before=%f after=%f", beforeUsage, led.Usage("t1"))
	}
	if st, err := os.Stat(filepath.Join(store.Path("jobs"), shortJob.JobID+".log")); err != nil || st.Size() > 400 {
		t.Fatalf("expected capped log file <=400 bytes, got size=%d err=%v", st.Size(), err)
	}

	// 4. Concurrent Submit with identical IdempotencyKey coalesces to ONE JobID.
	var wg sync.WaitGroup
	ids := make([]string, 6)
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			snap, err := sc.Submit(access, protocol.ExecStartRequest{
				IdempotencyKey: "concurrent-idem-1",
				Command:        "sleep 0.2",
				Cwd:            workDir,
				MemoryMiB:      128,
			})
			if err != nil {
				t.Errorf("concurrent Submit %d: %v", idx, err)
				return
			}
			ids[idx] = snap.JobID
		}(i)
	}
	wg.Wait()
	for i := 1; i < len(ids); i++ {
		if ids[i] != ids[0] || ids[0] == "" {
			t.Fatalf("expected all concurrent submits to share one JobID, got %v", ids)
		}
	}

	// 5. Cancel + FairShareFor race and full attribution on exec.cancel.
	attr := protocol.Attribution{
		HostID:      "srv_t1",
		WorkspaceID: "ws_1",
		AgentID:     "agent_1",
		ThreadID:    "thread_1",
		RequestID:   "req_cancel_1",
	}
	longJob, err := sc.Submit(access, protocol.ExecStartRequest{
		Attribution: attr,
		Command:     "sleep 10",
		Cwd:         workDir,
		MemoryMiB:   128,
	})
	if err != nil {
		t.Fatal(err)
	}
	var raceWG sync.WaitGroup
	raceWG.Add(2)
	go func() {
		defer raceWG.Done()
		for i := 0; i < 20; i++ {
			_ = sc.FairShareFor("t1")
		}
	}()
	go func() {
		defer raceWG.Done()
		if _, err := sc.Cancel("t1", longJob.JobID); err != nil {
			t.Errorf("Cancel: %v", err)
		}
	}()
	raceWG.Wait()
	// Wait for cancelled process to exit cleanly.
	_, _ = sc.Wait(context.Background(), "t1", protocol.ExecWaitRequest{JobID: longJob.JobID, TimeoutSec: 5})

	events, err := aud.ReadRange(0, 200)
	if err != nil {
		t.Fatal(err)
	}
	foundCancel := false
	for _, ev := range events {
		if ev.Record.Event.Action == "exec.cancel" && ev.Record.Event.JobID == longJob.JobID {
			if ev.Record.Event.HostID == "srv_t1" &&
				ev.Record.Event.WorkspaceID == "ws_1" &&
				ev.Record.Event.AgentID == "agent_1" &&
				ev.Record.Event.ThreadID == "thread_1" {
				foundCancel = true
			}
		}
	}
	if !foundCancel {
		t.Fatal("expected exec.cancel audit event with full HostID/WorkspaceID/AgentID/ThreadID attribution")
	}

	// 6. Rung 3 -> Rung 2 step-down resumes in-share normal jobs immediately while keeping borrowed paused.
	normalEntry := &jobEntry{
		snap: protocol.JobSnapshot{JobID: "j_norm", Tenant: "t1", State: protocol.JobPaused, Priority: protocol.PriorityNormal, Borrowed: false, StartedAt: 10},
	}
	borrowedEntry := &jobEntry{
		snap: protocol.JobSnapshot{JobID: "j_borrow", Tenant: "t1", State: protocol.JobPaused, Priority: protocol.PriorityNormal, Borrowed: true, StartedAt: 20},
		req:  protocol.ExecStartRequest{Restartable: true},
	}
	sc.mu.Lock()
	sc.running = append(sc.running, normalEntry, borrowedEntry)
	sc.ladderRung = 2
	prioOps := sc.applyLadderLocked()
	sc.mu.Unlock()
	applyPriorityOps(prioOps)

	normalEntry.mu.Lock()
	normState := normalEntry.snap.State
	normalEntry.mu.Unlock()
	borrowedEntry.mu.Lock()
	borrowState := borrowedEntry.snap.State
	borrowedEntry.mu.Unlock()
	if normState != protocol.JobRunning {
		t.Fatalf("expected in-share normal job to resume on Rung 3->2, got %s", normState)
	}
	if borrowState != protocol.JobPaused {
		t.Fatalf("expected borrowed job to stay paused at Rung 2, got %s", borrowState)
	}
	// Clean synthetic entries out of running list.
	sc.mu.Lock()
	sc.running = nil
	sc.ladderRung = 0
	sc.mu.Unlock()

	// 7. Pressure TTL clamp <= 600s and invalid charge rejection over pressure.sock.
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	sc.mu.Lock()
	sc.now = func() time.Time { return now }
	sc.mu.Unlock()
	if err := sc.ApplyPressure(PressureUpdate{Level: protocol.PressureDegraded, TTLSeconds: 99999}); err != nil {
		t.Fatal(err)
	}
	sc.mu.Lock()
	exp := sc.pressureExpires
	sc.mu.Unlock()
	if exp.Sub(now) != MaxPressureTTLSeconds*time.Second {
		t.Fatalf("expected TTL clamped to %ds, got %s", MaxPressureTTLSeconds, exp.Sub(now))
	}

	// Reject absurdly huge and negative charges on pressure socket.
	sockPath := filepath.Join(os.TempDir(), "vorteo-pcheck-"+store.Config().NodeID+".sock")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if err := sc.StartPressureHook(ctx, sockPath); err != nil {
		t.Fatal(err)
	}
	defer os.Remove(sockPath)
	unixClient := &http.Client{
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return net.Dial("unix", sockPath)
			},
		},
		Timeout: 5 * time.Second,
	}
	for _, badBody := range []string{
		`{"tenant":"t1","dominantUnits":1e20}`,
		`{"tenant":"t1","dominantUnits":-5}`,
		`{"tenant":"t1","gpuSec":-1}`,
	} {
		resp, err := unixClient.Post("http://unix/v1/charge", "application/json", strings.NewReader(badBody))
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("expected 400 for bad charge %s, got %d", badBody, resp.StatusCode)
		}
	}
	if runtime.GOOS == "darwin" {
		tooLong := "/tmp/" + strings.Repeat("a", 105) + ".sock"
		if err := sc.StartPressureHook(ctx, tooLong); err == nil {
			t.Fatal("expected macOS >=104-byte socket path to be rejected")
		}
	}
}
