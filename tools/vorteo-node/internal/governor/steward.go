package governor

import (
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

const (
	// DefaultStewardStatusPath is Steward's atomic 0644 host snapshot path on macOS.
	DefaultStewardStatusPath = "/Library/Steward/run/guard/host.json"
	// DefaultStewardWrapMinMiB wraps heavy jobs (>= 4 GiB) through steward-run
	// so they join Steward's fair RAM queue and enter ProtectedClaimPIDs.
	DefaultStewardWrapMinMiB int64 = 4096

	stewardMaxSnapshotBytes = 64 * 1024
	stewardMaxStaleness     = 30 * time.Second
)

type stewardHostSnapshot struct {
	UpdatedAt           string  `json:"updated_at"`
	AIActive            bool    `json:"ai_active"`
	RAMAIUsedGiB        float64 `json:"ram_ai_used_gib"`
	RAMPoolEffectiveGiB float64 `json:"ram_pool_effective_gib"`
	RAMBuildUsedGiB     float64 `json:"ram_build_used_gib"`
	RAMFreeForBurstGiB  float64 `json:"ram_free_for_burst_gib"`
	VMPressure          string  `json:"vm_pressure"`
	UserPoolFreeGiB     float64 `json:"user_pool_free_gib"`
	WaitingClaims       []any   `json:"waiting_claims"`
}

// StewardGovernor integrates an unprivileged vorteo-worker with Steward v1.1+
// via two zero-coupling OS seams:
//  1. Passive local reads of /Library/Steward/run/guard/host.json (<1 ms, 0 SSH hops)
//  2. Optional steward-run --mem wrapping for large-RAM jobs so they enter
//     Steward's fair queue and receive ProtectedClaimPIDs OOM-trim immunity.
type StewardGovernor struct {
	statusPath string
	runBinary  string
	wrapMinMiB int64
	now        func() time.Time
	lookPath   func(string) (string, error)
}

// NewSteward creates a StewardGovernor with sensible defaults.
func NewSteward(cfg Config) *StewardGovernor {
	statusPath := cfg.StatusPath
	if statusPath == "" {
		statusPath = DefaultStewardStatusPath
	}
	wrapMin := cfg.WrapMinMiB
	if wrapMin <= 0 {
		wrapMin = DefaultStewardWrapMinMiB
	}
	return &StewardGovernor{
		statusPath: statusPath,
		runBinary:  cfg.WrapCommand,
		wrapMinMiB: wrapMin,
		now:        time.Now,
		lookPath:   exec.LookPath,
	}
}

// DetectSteward reports whether Steward's host.json snapshot is present on disk.
func DetectSteward() bool {
	st, err := os.Stat(DefaultStewardStatusPath)
	return err == nil && !st.IsDir()
}

func (g *StewardGovernor) Name() string { return "steward" }

func (g *StewardGovernor) Snapshot(ownRSSMiB int64) (HostHeadroom, bool) {
	f, err := os.Open(g.statusPath)
	if err != nil {
		return HostHeadroom{}, false
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, stewardMaxSnapshotBytes+1))
	if err != nil || len(raw) == 0 || len(raw) > stewardMaxSnapshotBytes {
		return HostHeadroom{}, false
	}
	var snap stewardHostSnapshot
	if err := json.Unmarshal(raw, &snap); err != nil {
		return HostHeadroom{}, false
	}
	if strings.TrimSpace(snap.UpdatedAt) == "" {
		return HostHeadroom{}, false
	}
	ts, err := time.Parse(time.RFC3339, strings.TrimSpace(snap.UpdatedAt))
	if err != nil {
		return HostHeadroom{}, false
	}
	age := g.now().Sub(ts)
	if age > stewardMaxStaleness || age < -5*time.Second {
		return HostHeadroom{}, false
	}
	observed := ts

	// Subtract this worker's own live RSS so we never double-count our own jobs.
	otherBuildMiB := max(int64(0), int64(snap.RAMBuildUsedGiB*1024)-ownRSSMiB)
	extUsedMiB := int64(snap.RAMAIUsedGiB*1024) + otherBuildMiB

	vm := protocol.PressureGreen
	switch snap.VMPressure {
	case "critical":
		vm = protocol.PressureCritical
	case "warning", "warn", "degraded":
		vm = protocol.PressureDegraded
	}

	var sharedDiskFree int64
	if snap.UserPoolFreeGiB > 0 {
		sharedDiskFree = int64(snap.UserPoolFreeGiB * float64(1<<30))
	}

	return HostHeadroom{
		GovernorName:        "steward",
		ObservedAt:          observed,
		EffectivePoolMiB:    int64(snap.RAMPoolEffectiveGiB * 1024),
		OtherBuildUsedMiB:   otherBuildMiB,
		ExternalUsedMiB:     extUsedMiB,
		FreeForBurstMiB:     int64(snap.RAMFreeForBurstGiB * 1024),
		SharedDiskFreeBytes: sharedDiskFree,
		AIActive:            snap.AIActive,
		VMPressure:          vm,
		ExternalQueueDepth:  len(snap.WaitingClaims),
	}, true
}

func (g *StewardGovernor) WrapCommand(req protocol.ExecStartRequest, argv []string) ([]string, bool) {
	if len(argv) == 0 || req.MemoryMiB < g.wrapMinMiB {
		return argv, false
	}
	bin := g.runBinary
	if bin == "" {
		found, err := g.lookPath("steward-run")
		if err != nil {
			return argv, false
		}
		bin = found
	}
	memGiB := int(math.Ceil(float64(req.MemoryMiB) / 1024.0))
	if memGiB < 1 {
		memGiB = 1
	}
	args := []string{bin, "--mem", fmt.Sprintf("%dG", memGiB)}

	// Map Worker priority/localRank to Steward's intra-user --rank (-100..100; higher starts earlier).
	rank := 0
	switch req.Priority {
	case protocol.PriorityUrgent:
		rank = 50
	case protocol.PriorityBackground:
		rank = -50
	}
	if req.LocalRank != 0 {
		// Worker localRank uses lower=higher; invert cleanly into -100..100.
		rank = -req.LocalRank
	}
	if rank > 100 {
		rank = 100
	}
	if rank < -100 {
		rank = -100
	}
	if rank != 0 {
		args = append(args, "--rank", fmt.Sprintf("%d", rank))
	}
	if req.EstimatedSec > 0 {
		estMin := int(math.Ceil(float64(req.EstimatedSec) / 60.0))
		if estMin < 1 {
			estMin = 1
		}
		if estMin > 1440 {
			estMin = 1440
		}
		args = append(args, "--est-min", fmt.Sprintf("%d", estMin))
	}
	args = append(args, "--")
	args = append(args, argv...)
	return args, true
}
