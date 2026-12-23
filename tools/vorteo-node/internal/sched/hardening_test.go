package sched

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/audit"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/governor"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/profile"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

func TestParseByteSize(t *testing.T) {
	cases := []struct {
		in   string
		want int64
	}{
		{"", 0},
		{"0", 0},
		{"1024", 1024},
		{"500K", 500 << 10},
		{"64M", 64 << 20},
		{"20G", 20 << 30},
		{"100GiB", 100 << 30},
		{"1T", 1 << 40},
	}
	for _, tc := range cases {
		got, err := ParseByteSize(tc.in)
		if err != nil || got != tc.want {
			t.Fatalf("ParseByteSize(%q) = (%d, %v), want (%d, nil)", tc.in, got, err, tc.want)
		}
	}
	for _, bad := range []string{"-5G", "abc", "12X", "999999999999T"} {
		if _, err := ParseByteSize(bad); err == nil {
			t.Fatalf("expected error for ParseByteSize(%q)", bad)
		}
	}
}

func TestPressureTTLExpiryReleasesReservedMemory(t *testing.T) {
	root := t.TempDir()
	store, err := identity.Init(filepath.Join(root, "state"), identity.Config{
		Profile:      protocol.ProfileFullUser,
		MaxMemoryMiB: 16384,
	})
	if err != nil {
		t.Fatal(err)
	}
	aud, err := audit.Open(store.Path("audit"), store.Config().NodeID, store.FP, store.Key, protocol.AuditModeBuffered)
	if err != nil {
		t.Fatal(err)
	}
	defer aud.Close()
	sc, err := New(store.Path("jobs"), store, aud)
	if err != nil {
		t.Fatal(err)
	}

	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	sc.mu.Lock()
	sc.now = func() time.Time { return now }
	sc.mu.Unlock()

	res := int64(4096)
	if err := sc.ApplyPressure(PressureUpdate{
		Source:         "omlx",
		Level:          protocol.PressureDegraded,
		ReservedMemMiB: &res,
		TTLSeconds:     30,
	}); err != nil {
		t.Fatal(err)
	}
	stBefore := sc.PressureStatus()
	if stBefore.ReservedMemMiB < 4096 || stBefore.Level != protocol.PressureDegraded {
		t.Fatalf("expected degraded + >=4096 MiB reserved, got %+v", stBefore)
	}

	// Advance past TTL and run maintenance; BOTH pressureLevel AND extReservedMiB must clear.
	now = now.Add(45 * time.Second)
	sc.sampleAndMaintain()
	stAfter := sc.PressureStatus()
	if stAfter.Level != protocol.PressureGreen {
		t.Fatalf("expected pressure reset to green after TTL expiry, got %s", stAfter.Level)
	}
	sc.mu.Lock()
	extRes := sc.extReservedMiB
	sc.mu.Unlock()
	if extRes != 0 {
		t.Fatalf("expected extReservedMiB=0 after TTL expiry, got %d", extRes)
	}
}

func TestFloorOnlyLadderAvoidsSIGSTOPForNonRestartableJobs(t *testing.T) {
	root := t.TempDir()
	store, err := identity.Init(filepath.Join(root, "state"), identity.Config{
		Profile:      protocol.ProfileFullUser,
		MaxMemoryMiB: 16384,
	})
	if err != nil {
		t.Fatal(err)
	}
	aud, err := audit.Open(store.Path("audit"), store.Config().NodeID, store.FP, store.Key, protocol.AuditModeBuffered)
	if err != nil {
		t.Fatal(err)
	}
	defer aud.Close()
	sc, err := New(store.Path("jobs"), store, aud)
	if err != nil {
		t.Fatal(err)
	}

	nonRestartable := &jobEntry{
		snap: protocol.JobSnapshot{JobID: "j_live", Tenant: "t1", State: protocol.JobRunning, Priority: protocol.PriorityBackground, Borrowed: true, StartedAt: 10},
		req:  protocol.ExecStartRequest{Restartable: false},
		pgid: 0, // synthetic entry; no real signal sent
	}
	restartable := &jobEntry{
		snap: protocol.JobSnapshot{JobID: "j_restart", Tenant: "t1", State: protocol.JobRunning, Priority: protocol.PriorityBackground, Borrowed: true, StartedAt: 20},
		req:  protocol.ExecStartRequest{Restartable: true},
		pgid: 0,
	}

	sc.mu.Lock()
	sc.running = []*jobEntry{nonRestartable, restartable}
	sc.ladderRung = 3
	_ = sc.applyLadderLocked()
	sc.mu.Unlock()

	if nonRestartable.snap.State != protocol.JobRunning {
		t.Fatalf("non-restartable job must stay running (floor-only nice) at Rung 3, got %s", nonRestartable.snap.State)
	}
	if restartable.snap.State != protocol.JobPaused {
		t.Fatalf("restartable job should pause at Rung 3, got %s", restartable.snap.State)
	}

	sc.mu.Lock()
	sc.ladderRung = 0
	_ = sc.applyLadderLocked()
	sc.mu.Unlock()
	if restartable.snap.State != protocol.JobRunning {
		t.Fatalf("restartable job should resume at Rung 0, got %s", restartable.snap.State)
	}
}

func TestMinimalEnvPreservesAndSteersTMPDIR(t *testing.T) {
	home := t.TempDir()
	dotTmp := filepath.Join(home, ".tmp")
	if err := os.MkdirAll(dotTmp, 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("TMPDIR", "/custom/steward/tmp")

	singleEnv := minimalEnv()
	if !envHas(singleEnv, "TMPDIR=/custom/steward/tmp") {
		t.Fatalf("expected single-user minimalEnv to preserve TMPDIR, got %v", singleEnv)
	}

	t.Setenv("TMPDIR", "")
	fallbackEnv := minimalEnv()
	if !envHas(fallbackEnv, "TMPDIR="+dotTmp) {
		t.Fatalf("expected single-user minimalEnv to fall back to $HOME/.tmp when present, got %v", fallbackEnv)
	}
}

func envHas(env []string, want string) bool {
	for _, kv := range env {
		if kv == want {
			return true
		}
	}
	return false
}

func TestTier1StorageQuotaAndOSDiskFloor(t *testing.T) {
	root := t.TempDir()
	work := filepath.Join(root, "work")
	if err := os.MkdirAll(work, 0700); err != nil {
		t.Fatal(err)
	}
	// Seed 2048 bytes into tenant root.
	if err := os.WriteFile(filepath.Join(work, "seed.bin"), make([]byte, 2048), 0600); err != nil {
		t.Fatal(err)
	}

	store, err := identity.Init(filepath.Join(root, "state"), identity.Config{
		Profile:          protocol.ProfileFullUser,
		MinFreeDiskBytes: 10 << 20, // 10 MiB OS floor
		DefaultRoot:      work,
	})
	if err != nil {
		t.Fatal(err)
	}
	aud, err := audit.Open(store.Path("audit"), store.Config().NodeID, store.FP, store.Key, protocol.AuditModeBuffered)
	if err != nil {
		t.Fatal(err)
	}
	defer aud.Close()

	sg := NewStorageGuard(store.Root, store, aud)
	fakeFree := int64(50 << 20) // 50 MiB free initially
	sg.freeFn = func(string) (int64, error) { return fakeFree, nil }

	access := profile.AccessContext{
		Profile:      protocol.ProfileFullUser,
		AllowedRoots: []string{work},
		DefaultRoot:  work,
		Peer: identity.PeerGrant{
			HostID:          "host_alice",
			Tenant:          "alice",
			MaxStorageBytes: 4096, // 4 KiB soft quota
		},
	}

	// Within quota (2048 + 1024 <= 4096).
	if err := sg.CheckAdmission(access, 1024, "fs.write"); err != nil {
		t.Fatalf("expected within-quota admission to succeed, got %v", err)
	}
	sg.RecordWrite("alice", 1024)

	// Exceeding per-tenant quota (3072 + 2048 > 4096).
	err = sg.CheckAdmission(access, 2048, "transfer.push")
	if !errors.Is(err, ErrStorageQuotaExceeded) {
		t.Fatalf("expected ErrStorageQuotaExceeded on tenant quota breach, got %v", err)
	}

	// Breaching machine-wide OS disk floor (5 MiB free < 10 MiB floor).
	fakeFree = 5 << 20
	err = sg.CheckAdmission(access, 0, "exec.start")
	if !errors.Is(err, ErrStorageQuotaExceeded) || !strings.Contains(err.Error(), "OS safety floor") {
		t.Fatalf("expected OS safety floor breach, got %v", err)
	}

	// Disk fullness cap: 90% of a 1 GiB disk keeps 102 MiB clear, above the 10 MiB floor.
	if err := store.UpdateConfig(func(c *identity.Config) error {
		c.MaxDiskPercent = 90
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	sg.totalFn = func(string) (int64, error) { return 1 << 30, nil }
	fakeFree = 200 << 20
	if err := sg.CheckAdmission(access, 0, "exec.start"); err != nil {
		t.Fatalf("expected admission at 80%% full under a 90%% cap, got %v", err)
	}
	fakeFree = 50 << 20
	if err := sg.CheckAdmission(access, 0, "exec.start"); !errors.Is(err, ErrStorageQuotaExceeded) {
		t.Fatalf("expected refusal at 95%% full under a 90%% cap, got %v", err)
	}
	if err := store.UpdateConfig(func(c *identity.Config) error {
		c.MaxDiskPercent = 0
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// Verify audit trail captured both storage denials.
	events, err := aud.ReadRange(0, 50)
	if err != nil {
		t.Fatal(err)
	}
	var sawQuota, sawFloor bool
	for _, ev := range events {
		if ev.Record.Event.Action == "storage.quota_exceeded" {
			sawQuota = true
		}
		if ev.Record.Event.Action == "storage.disk_floor_breached" {
			sawFloor = true
		}
	}
	if !sawQuota || !sawFloor {
		t.Fatalf("expected both storage.quota_exceeded and storage.disk_floor_breached audit events (quota=%v floor=%v)", sawQuota, sawFloor)
	}
}

func TestQueuePositionsEstimatedRemainingAndRollingStats(t *testing.T) {
	root := t.TempDir()
	work := filepath.Join(root, "work")
	_ = os.MkdirAll(work, 0700)

	store, err := identity.Init(filepath.Join(root, "state"), identity.Config{
		Profile:       protocol.ProfileFullUser,
		MaxMemoryMiB:  2048,
		ReservedOSMiB: 512, // build pool = 1536 MiB
		DefaultRoot:   work,
	})
	if err != nil {
		t.Fatal(err)
	}
	aud, err := audit.Open(store.Path("audit"), store.Config().NodeID, store.FP, store.Key, protocol.AuditModeBuffered)
	if err != nil {
		t.Fatal(err)
	}
	defer aud.Close()
	sc, err := New(store.Path("jobs"), store, aud)
	if err != nil {
		t.Fatal(err)
	}

	alice := profile.AccessContext{
		Profile:     protocol.ProfileFullUser,
		DefaultRoot: work,
		Peer: identity.PeerGrant{
			HostID:       "host_a",
			Tenant:       "alice",
			Capabilities: []protocol.Capability{protocol.CapExec},
		},
	}
	bob := profile.AccessContext{
		Profile:     protocol.ProfileFullUser,
		DefaultRoot: work,
		Peer: identity.PeerGrant{
			HostID:       "host_b",
			Tenant:       "bob",
			Capabilities: []protocol.Capability{protocol.CapExec},
		},
	}

	// Fill pool with a short running job carrying advisory EstimatedSec.
	jRun, err := sc.Submit(alice, protocol.ExecStartRequest{
		Command:      "sleep 0.4",
		Cwd:          work,
		MemoryMiB:    1024,
		EstimatedSec: 120,
	})
	if err != nil {
		t.Fatal(err)
	}
	if jRun.State != protocol.JobRunning || jRun.EstimatedRemainingSec <= 0 {
		t.Fatalf("expected running job with positive EstimatedRemainingSec, got %+v", jRun)
	}

	// Enqueue two more jobs that cannot fit yet (1024 + 1024 > 1536).
	jQ1, err := sc.Submit(bob, protocol.ExecStartRequest{
		Command:   "echo bob",
		Cwd:       work,
		MemoryMiB: 1024,
	})
	if err != nil {
		t.Fatal(err)
	}
	jQ2, err := sc.Submit(alice, protocol.ExecStartRequest{
		Command:   "echo alice2",
		Cwd:       work,
		MemoryMiB: 1024,
	})
	if err != nil {
		t.Fatal(err)
	}

	if sc.BeginIdleUpdate() {
		t.Fatal("automatic update accepted while jobs were running and queued")
	}

	snap1, err := sc.Get("bob", jQ1.JobID)
	if err != nil {
		t.Fatal(err)
	}
	snap2, err := sc.Get("alice", jQ2.JobID)
	if err != nil {
		t.Fatal(err)
	}
	if snap1.State != protocol.JobQueued || snap2.State != protocol.JobQueued {
		t.Fatalf("expected queued jobs, got %s and %s", snap1.State, snap2.State)
	}
	if snap1.QueuePosition == 0 || snap2.QueuePosition == 0 || snap1.QueuePosition == snap2.QueuePosition {
		t.Fatalf("expected distinct 1-based queue positions, got pos1=%d pos2=%d", snap1.QueuePosition, snap2.QueuePosition)
	}
	second := snap2
	if snap1.QueuePosition > snap2.QueuePosition {
		second = snap1
	}
	if second.QueuedAheadMemMiB != 1024 {
		t.Fatalf("expected second waiter to see 1024 MiB queued ahead, got %d", second.QueuedAheadMemMiB)
	}

	// Wait for all jobs to complete and verify rolling QueueStats populated.
	for _, tc := range []struct {
		tenant string
		id     string
	}{{"alice", jRun.JobID}, {"bob", jQ1.JobID}, {"alice", jQ2.JobID}} {
		if _, err := sc.Wait(context.Background(), tc.tenant, protocol.ExecWaitRequest{JobID: tc.id, TimeoutSec: 5}); err != nil {
			t.Fatal(err)
		}
	}
	stats := sc.QueueStats()
	if stats.Completed1h < 3 || stats.MedianRunSec24h <= 0 || stats.P90RunSec24h <= 0 {
		t.Fatalf("expected populated rolling QueueStats, got %+v", stats)
	}
}

func TestStewardGovernorWrapsLargeJobAndReadsHeadroom(t *testing.T) {
	root := t.TempDir()
	work := filepath.Join(root, "work")
	_ = os.MkdirAll(work, 0700)

	// Write a fresh Steward host.json fixture.
	statusPath := filepath.Join(root, "host.json")
	hostJSON := `{"updated_at":"` + time.Now().UTC().Format(time.RFC3339) + `","ai_active":true,"ram_free_for_burst_gib":180,"user_pool_free_gib":420,"vm_pressure":"normal"}`
	if err := os.WriteFile(statusPath, []byte(hostJSON), 0644); err != nil {
		t.Fatal(err)
	}
	// Write a fake steward-run wrapper that records its arguments and executes the command after "--".
	argsFile := filepath.Join(root, "steward-args.txt")
	wrapperPath := filepath.Join(root, "fake-steward-run.sh")
	wrapperScript := "#!/bin/sh\nprintf '%s\\n' \"$@\" > " + argsFile + "\nwhile [ \"$#\" -gt 0 ]; do\n  if [ \"$1\" = \"--\" ]; then shift; break; fi\n  shift\ndone\nexec \"$@\"\n"
	if err := os.WriteFile(wrapperPath, []byte(wrapperScript), 0755); err != nil {
		t.Fatal(err)
	}

	store, err := identity.Init(filepath.Join(root, "state"), identity.Config{
		Profile:      protocol.ProfileFullUser,
		MaxMemoryMiB: 16384,
		DefaultRoot:  work,
	})
	if err != nil {
		t.Fatal(err)
	}
	aud, err := audit.Open(store.Path("audit"), store.Config().NodeID, store.FP, store.Key, protocol.AuditModeBuffered)
	if err != nil {
		t.Fatal(err)
	}
	defer aud.Close()
	sc, err := New(store.Path("jobs"), store, aud)
	if err != nil {
		t.Fatal(err)
	}
	gov, err := governor.New(governor.Config{
		Kind:        "steward",
		StatusPath:  statusPath,
		WrapCommand: wrapperPath,
		WrapMinMiB:  2048,
	})
	if err != nil {
		t.Fatal(err)
	}
	sc.SetGovernor(gov)
	sc.sampleAndMaintain()

	if sc.GovernorName() != "steward" {
		t.Fatalf("expected governor name steward, got %q", sc.GovernorName())
	}
	if sc.GovernorSharedDiskFree() != 420*(1<<30) {
		t.Fatalf("expected 420 GiB shared disk free, got %d", sc.GovernorSharedDiskFree())
	}
	if sc.PressureStatus().Level != protocol.PressureDegraded {
		t.Fatalf("expected AI-active steward snapshot to set degraded pressure, got %s", sc.PressureStatus().Level)
	}

	access := profile.AccessContext{
		Profile:     protocol.ProfileFullUser,
		DefaultRoot: work,
		Peer: identity.PeerGrant{
			HostID:       "host_a",
			Tenant:       "alice",
			Capabilities: []protocol.Capability{protocol.CapExec},
		},
	}
	job, err := sc.Submit(access, protocol.ExecStartRequest{
		Command:      "echo steward-wrapped-ok",
		Cwd:          work,
		MemoryMiB:    4096,
		EstimatedSec: 300,
	})
	if err != nil {
		t.Fatal(err)
	}
	w, err := sc.Wait(context.Background(), "alice", protocol.ExecWaitRequest{JobID: job.JobID, TimeoutSec: 5})
	if err != nil || w.Job.State != protocol.JobSucceeded {
		t.Fatalf("expected wrapped job to succeed, got %+v err=%v", w, err)
	}
	rawArgs, err := os.ReadFile(argsFile)
	if err != nil {
		t.Fatalf("expected fake steward-run to be invoked: %v", err)
	}
	argsStr := string(rawArgs)
	if !strings.Contains(argsStr, "--mem") || !strings.Contains(argsStr, "4") || !strings.Contains(argsStr, "--est-min") {
		t.Fatalf("expected steward-run flags in wrapper args, got:\n%s", argsStr)
	}
}

func TestStewardPressureLadderStepsDownWithExternalMemoryAndStaleRecovery(t *testing.T) {
	root := t.TempDir()
	work := filepath.Join(root, "work")
	_ = os.MkdirAll(work, 0700)
	statusPath := filepath.Join(root, "host.json")

	store, err := identity.Init(filepath.Join(root, "state"), identity.Config{
		Profile:       protocol.ProfileFullUser,
		MaxMemoryMiB:  32768,
		ReservedOSMiB: 4096,
		DefaultRoot:   work,
	})
	if err != nil {
		t.Fatal(err)
	}
	aud, err := audit.Open(store.Path("audit"), store.Config().NodeID, store.FP, store.Key, protocol.AuditModeBuffered)
	if err != nil {
		t.Fatal(err)
	}
	defer aud.Close()
	sc, err := New(store.Path("jobs"), store, aud)
	if err != nil {
		t.Fatal(err)
	}

	now := time.Date(2026, 12, 14, 13, 0, 0, 0, time.UTC)
	sc.mu.Lock()
	sc.now = func() time.Time { return now }
	sc.mu.Unlock()

	writeHost := func(ts time.Time, aiActive bool, aiGiB, effPoolGiB, buildGiB float64, vm string) {
		body := `{"updated_at":"` + ts.Format(time.RFC3339) +
			`","ai_active":` + boolStr(aiActive) +
			`,"ram_ai_used_gib":` + floatStr(aiGiB) +
			`,"ram_pool_effective_gib":` + floatStr(effPoolGiB) +
			`,"ram_build_used_gib":` + floatStr(buildGiB) +
			`,"ram_free_for_burst_gib":` + floatStr(effPoolGiB-buildGiB) +
			`,"vm_pressure":"` + vm + `","user_pool_free_gib":200}`
		if err := os.WriteFile(statusPath, []byte(body), 0644); err != nil {
			t.Fatal(err)
		}
	}

	gov := governor.NewSteward(governor.Config{Kind: "steward", StatusPath: statusPath})
	// Use wall-clock freshness in host.json while advancing scheduler clock for step-down.
	sc.SetGovernor(gov)

	// 1. Tick 1: AIActive=true escalates to Rung 1, and buildPoolMemLocked subtracts both otherBuildGiB and pressure.sock extReservedMiB.
	writeHost(time.Now().UTC(), true, 32, 100, 10, "normal")
	extRes := int64(2048)
	if err := sc.ApplyPressure(PressureUpdate{Source: "omlx", Level: protocol.PressureGreen, ReservedMemMiB: &extRes, TTLSeconds: 300}); err != nil {
		t.Fatal(err)
	}
	sc.sampleAndMaintain()
	if st := sc.PressureStatus(); st.LadderRung != 1 {
		t.Fatalf("expected rung 1 under AIActive, got %+v", st)
	}
	// EffectivePool(100 GiB) - OtherBuild(10 GiB) - extReserved(2 GiB) = 88 GiB.
	wantPool := int64((100-10)*1024 - 2048)
	if st := sc.PressureStatus(); st.TotalBuildMiB != wantPool {
		t.Fatalf("expected build pool %d MiB (subtracts other build + extReservedMiB), got %d", wantPool, st.TotalBuildMiB)
	}

	// 2. Tick 2: AI stops, but Steward still reports 2 GiB external build memory.
	// Advancing calm time past calmStepDownInterval MUST step rung 1 -> 0 (B2 regression).
	writeHost(time.Now().UTC(), false, 0, 100, 2, "normal")
	now = now.Add(5 * time.Second)
	sc.sampleAndMaintain()
	now = now.Add(2 * time.Minute)
	sc.sampleAndMaintain()
	if st := sc.PressureStatus(); st.LadderRung != 0 || st.Level != protocol.PressureGreen {
		t.Fatalf("expected rung 0 after calm period despite Steward ExternalUsedMiB>0, got %+v", st)
	}

	// 3. Single critical VM pressure reading pins Rung 3, then steps down cleanly 3 -> 2 -> 1 -> 0 once normal.
	writeHost(time.Now().UTC(), false, 0, 100, 2, "critical")
	sc.sampleAndMaintain()
	if st := sc.PressureStatus(); st.LadderRung != 3 {
		t.Fatalf("expected rung 3 on critical vm_pressure, got %+v", st)
	}
	writeHost(time.Now().UTC(), false, 0, 100, 2, "normal")
	for want := 2; want >= 0; want-- {
		now = now.Add(65 * time.Second)
		sc.sampleAndMaintain()
		if st := sc.PressureStatus(); st.LadderRung != want {
			t.Fatalf("expected step-down to rung %d, got %+v", want, st)
		}
	}

	// 4. Stale host.json (>30s old) clears govPoolMiB and govExtUsedMiB cleanly.
	writeHost(time.Now().UTC().Add(-5*time.Minute), false, 0, 100, 20, "normal")
	sc.sampleAndMaintain()
	sc.mu.Lock()
	govPool, govExt := sc.govPoolMiB, sc.govExtUsedMiB
	sc.mu.Unlock()
	if govPool != 0 || govExt != 0 {
		t.Fatalf("expected stale host.json to clear governor pool/ext memory, got pool=%d ext=%d", govPool, govExt)
	}
}

func boolStr(b bool) string {
	if b {
		return "true"
	}
	return "false"
}

func floatStr(f float64) string {
	return fmt.Sprintf("%.1f", f)
}
