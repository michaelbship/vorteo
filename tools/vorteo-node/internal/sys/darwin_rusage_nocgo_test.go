//go:build darwin && !cgo

package sys

import (
	"math"
	"testing"
)

func TestParseBatchedDarwinPS(t *testing.T) {
	raw := `  100   1024   0:01.25
  200   4096   1:02.50
  200   2048   0:10.00
  300   8192 1:00:00.00
  200   1024 0:00:02.50
`
	got := parseBatchedDarwinPS(raw, 200)
	if got.ProcCount != 3 {
		t.Fatalf("ProcCount = %d, want 3", got.ProcCount)
	}
	wantRSS := int64(4096+2048+1024) * 1024
	if got.RSSBytes != wantRSS {
		t.Fatalf("RSSBytes = %d, want %d", got.RSSBytes, wantRSS)
	}
	wantCPU := 62.50 + 10.00 + 2.50
	if math.Abs(got.CPUTimeSec-wantCPU) > 1e-6 {
		t.Fatalf("CPUTimeSec = %v, want %v", got.CPUTimeSec, wantCPU)
	}
}
