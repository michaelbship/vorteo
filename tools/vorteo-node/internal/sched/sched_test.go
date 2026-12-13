package sched

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/audit"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/ledger"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/profile"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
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
