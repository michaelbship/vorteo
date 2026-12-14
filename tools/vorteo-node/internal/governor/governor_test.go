package governor

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

func TestStewardGovernorSnapshotAndStaleness(t *testing.T) {
	dir := t.TempDir()
	hostPath := filepath.Join(dir, "host.json")
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)

	gov := NewSteward(Config{Kind: "steward", StatusPath: hostPath})
	gov.now = func() time.Time { return now }

	fresh := map[string]any{
		"updated_at":             now.Add(-5 * time.Second).Format(time.RFC3339),
		"ai_active":              true,
		"ram_ai_used_gib":        200.0,
		"ram_pool_effective_gib": 160.0,
		"ram_build_used_gib":     20.0,
		"ram_free_for_burst_gib": 140.0,
		"vm_pressure":            "normal",
		"user_pool_free_gib":     240.0,
		"waiting_claims":         []any{map[string]any{"id": "bob.1"}},
	}
	raw, _ := json.Marshal(fresh)
	if err := os.WriteFile(hostPath, raw, 0644); err != nil {
		t.Fatal(err)
	}

	// Subtract 4 GiB of our own RSS so otherBuildMiB = 16 GiB, extUsed = 216 GiB.
	hr, ok := gov.Snapshot(4096)
	if !ok {
		t.Fatal("expected fresh Steward snapshot to succeed")
	}
	if !hr.AIActive || hr.EffectivePoolMiB != 160*1024 || hr.ExternalUsedMiB != 216*1024 || hr.ExternalQueueDepth != 1 {
		t.Fatalf("unexpected headroom: %+v", hr)
	}
	if hr.SharedDiskFreeBytes != 240*(1<<30) {
		t.Fatalf("expected 240 GiB shared disk free, got %d", hr.SharedDiskFreeBytes)
	}

	// Stale snapshot (>30s old) must be ignored.
	fresh["updated_at"] = now.Add(-60 * time.Second).Format(time.RFC3339)
	rawStale, _ := json.Marshal(fresh)
	_ = os.WriteFile(hostPath, rawStale, 0644)
	if _, ok := gov.Snapshot(0); ok {
		t.Fatal("expected stale Steward snapshot to be rejected")
	}

	// Missing updated_at must NOT be treated as fresh.
	delete(fresh, "updated_at")
	rawNoTS, _ := json.Marshal(fresh)
	_ = os.WriteFile(hostPath, rawNoTS, 0644)
	if _, ok := gov.Snapshot(0); ok {
		t.Fatal("expected Steward snapshot without updated_at to be rejected")
	}
}

func TestStewardGovernorWrapCommand(t *testing.T) {
	gov := NewSteward(Config{
		Kind:        "steward",
		WrapCommand: "/usr/local/bin/steward-run",
		WrapMinMiB:  4096,
	})

	// Small job (<4 GiB) runs directly without wrapping.
	argv := []string{"/bin/sh", "-c", "echo hi"}
	out, wrapped := gov.WrapCommand(protocol.ExecStartRequest{MemoryMiB: 512}, argv)
	if wrapped || !reflect.DeepEqual(out, argv) {
		t.Fatalf("expected small job unwrapped, got wrapped=%v out=%v", wrapped, out)
	}

	// Large job (>=4 GiB) wraps cleanly with --mem, --rank, and --est-min.
	out, wrapped = gov.WrapCommand(protocol.ExecStartRequest{
		MemoryMiB:    49152, // 48 GiB
		Priority:     protocol.PriorityUrgent,
		EstimatedSec: 900, // 15 min
	}, []string{"ffmpeg", "-i", "in.mov"})
	want := []string{"/usr/local/bin/steward-run", "--mem", "48G", "--rank", "50", "--est-min", "15", "--", "ffmpeg", "-i", "in.mov"}
	if !wrapped || !reflect.DeepEqual(out, want) {
		t.Fatalf("WrapCommand = (wrapped=%v, %v), want (true, %v)", wrapped, out, want)
	}
}
