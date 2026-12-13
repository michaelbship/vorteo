package ledger_test

import (
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/ledger"
)

func TestWALReplayDedupTruncateAndCompact(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)

	st, err := ledger.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	st.SetClock(func() time.Time { return now })

	// Invalid charges rejected.
	if err := st.Charge("a", -1, 0, 0, 0); err == nil {
		t.Fatal("expected negative charge error")
	}
	if err := st.Charge("a", math.NaN(), 0, 0, 0); err == nil {
		t.Fatal("expected NaN charge error")
	}
	if err := st.Charge("a", math.Inf(1), 0, 0, 0); err == nil {
		t.Fatal("expected Inf charge error")
	}

	// Write 2 entries, snapshot the WAL before compacting, then compact to save checkpoint at seq=2.
	if err := st.Charge("alice", 10, 1, 0, 0); err != nil {
		t.Fatal(err)
	}
	if err := st.Charge("alice", 20, 2, 0, 0); err != nil {
		t.Fatal(err)
	}
	walPath := filepath.Join(dir, "fairshare.wal.jsonl")
	preCompactWAL, err := os.ReadFile(walPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Compact(); err != nil {
		t.Fatal(err)
	}
	// Charge a 3rd entry (seq=3) after compact.
	if err := st.Charge("alice", 5, 0.5, 0, 0); err != nil {
		t.Fatal(err)
	}
	postCompactWAL, err := os.ReadFile(walPath)
	if err != nil {
		t.Fatal(err)
	}
	_ = st.Close()

	// Simulate crash: checkpoint is at seq=2, WAL STILL contains seq=1, seq=2, seq=3,
	// PLUS an incomplete trailing crash line without newline!
	// First rewrite checkpoint to seq=2 by opening cleanly? Wait: Close() compacted at seq=3,
	// so let's build the exact crash scenario directly!
	dir2 := t.TempDir()
	st2, err := ledger.Open(dir2)
	if err != nil {
		t.Fatal(err)
	}
	st2.SetClock(func() time.Time { return now })
	_ = st2.Charge("alice", 10, 1, 0, 0)
	_ = st2.Charge("alice", 20, 2, 0, 0)
	walBefore, _ := os.ReadFile(filepath.Join(dir2, "fairshare.wal.jsonl"))
	_ = st2.Compact() // checkpoint is now at seq=2 (alice=30)
	_ = st2.Charge("alice", 5, 0.5, 0, 0) // seq=3 in WAL
	walAfter, _ := os.ReadFile(filepath.Join(dir2, "fairshare.wal.jsonl"))
	// Save checkpoint at seq=2 BEFORE Close() advances it.
	ckptAt2, _ := os.ReadFile(filepath.Join(dir2, "fairshare-checkpoint.json"))
	_ = st2.Close()

	// Restore checkpoint at seq=2 and write combined WAL [seq1, seq2, seq3, partial-crash-line].
	_ = os.WriteFile(filepath.Join(dir2, "fairshare-checkpoint.json"), ckptAt2, 0600)
	combinedWAL := append(append([]byte(nil), walBefore...), walAfter...)
	combinedWAL = append(combinedWAL, []byte(`{"seq":4,"tenant":"alice","deltaUsage":99`)...)
	_ = os.WriteFile(filepath.Join(dir2, "fairshare.wal.jsonl"), combinedWAL, 0600)

	// Reopen: MUST skip seq 1 & 2 (no double-counting!), apply seq 3 (total = 35),
	// and truncate the incomplete trailing crash line!
	recovered, err := ledger.Open(dir2)
	if err != nil {
		t.Fatalf("Open after crash failed: %v", err)
	}
	recovered.SetClock(func() time.Time { return now })
	got := recovered.Usage("alice")
	if math.Abs(got-35.0) > 1e-6 {
		t.Fatalf("expected deduplicated usage 35.0 (no double-counting), got %f", got)
	}
	// Subsequent charge must succeed cleanly on truncated WAL.
	if err := recovered.Charge("alice", 7, 1, 0, 0); err != nil {
		t.Fatalf("charge after crash recovery failed: %v", err)
	}
	_ = recovered.Close()

	reopened, err := ledger.Open(dir2)
	if err != nil {
		t.Fatal(err)
	}
	reopened.SetClock(func() time.Time { return now })
	if got2 := reopened.Usage("alice"); math.Abs(got2-42.0) > 1e-6 {
		t.Fatalf("expected usage 42.0 after reopen, got %f", got2)
	}
	_ = reopened.Close()
	_, _ = preCompactWAL, postCompactWAL
}
