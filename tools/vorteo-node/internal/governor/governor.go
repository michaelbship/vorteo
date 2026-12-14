// Package governor defines a thin, optional HostGovernor seam allowing an
// unprivileged vorteo-worker to coordinate with an OS-level resource governor
// (such as Steward on shared macOS boxes, or systemd/Slurm in future adapters)
// without coupling the worker core to any specific host governor.
package governor

import (
	"fmt"
	"strings"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

// HostHeadroom describes cross-user host capacity reported by an external governor.
type HostHeadroom struct {
	GovernorName        string
	ObservedAt          time.Time
	EffectivePoolMiB    int64                  // 0 = use local auto-detect
	OtherBuildUsedMiB   int64                  // build RAM consumed by other users outside this worker
	ExternalUsedMiB     int64                  // total memory consumed outside this worker (AI + other builds)
	FreeForBurstMiB     int64                  // remaining shared build pool headroom
	SharedDiskFreeBytes int64                  // 0 = use local statfs only
	AIActive            bool                   // shared local AI inference active (e.g. oMLX)
	VMPressure          protocol.PressureLevel // kernel VM pressure reported by governor
	ExternalQueueDepth  int                    // cross-user waiting jobs reported by governor
}

// HostGovernor is the minimal two-method seam between vorteo-worker and an
// optional host-level resource governor.
type HostGovernor interface {
	// Name returns the canonical governor identifier ("none", "steward", ...).
	Name() string
	// Snapshot reads current host headroom (e.g., from a local atomic status file).
	// Returns ok=false when unavailable or stale.
	Snapshot(ownRSSMiB int64) (HostHeadroom, bool)
	// WrapCommand optionally wraps argv with the governor's admission wrapper
	// (e.g., steward-run --mem ...) when a job crosses the governor's threshold.
	// Returns wrapped=false when argv should run directly.
	WrapCommand(req protocol.ExecStartRequest, argv []string) ([]string, bool)
}

// Config configures which HostGovernor adapter is active.
type Config struct {
	Kind        string // "" | "none" | "steward"
	StatusPath  string // optional override (e.g. /Library/Steward/run/guard/host.json)
	WrapCommand string // optional override (e.g. steward-run binary path)
	WrapMinMiB  int64  // minimum job memoryMiB to wrap (default 4096 MiB = 4 GiB)
}

// New builds the configured HostGovernor ("none" by default).
func New(cfg Config) (HostGovernor, error) {
	kind := strings.ToLower(strings.TrimSpace(cfg.Kind))
	switch kind {
	case "", "none":
		return noneGovernor{}, nil
	case "steward":
		return NewSteward(cfg), nil
	default:
		return nil, fmt.Errorf("unsupported host governor %q (supported: none, steward)", cfg.Kind)
	}
}

type noneGovernor struct{}

func (noneGovernor) Name() string { return "none" }
func (noneGovernor) Snapshot(int64) (HostHeadroom, bool) {
	return HostHeadroom{}, false
}
func (noneGovernor) WrapCommand(_ protocol.ExecStartRequest, argv []string) ([]string, bool) {
	return argv, false
}
