// Package sys abstracts OS-specific telemetry, process-tree resource accounting,
// priority/throttling controls, multi-tenant OS user spawning, and service unit generation.
// MVP ships darwin and linux adapters; future OSes (e.g. windows) implement this boundary.
package sys

import (
	"encoding/json"
	"errors"
	"os/exec"
	"runtime"
	"strings"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

// ErrPrivilegedOSUser is returned when an OS account resolves to uid 0 or gid 0.
var ErrPrivilegedOSUser = errors.New("refusing privileged OS account (uid=0 or gid=0)")

// ProcessTreeUsage sums live memory and CPU time across a job's process group / subtree.
type ProcessTreeUsage struct {
	RSSBytes   int64
	CPUTimeSec float64
	ProcCount  int
}

// OSUserInfo describes a resolved non-root OS account for multi-tenant execution.
type OSUserInfo struct {
	Username string
	UID      uint32
	GID      uint32
	Groups   []uint32
	HomeDir  string
}

// ServiceSpec parameterizes launchd or systemd unit generation.
type ServiceSpec struct {
	BinaryPath string
	StateDir   string
	User       string // empty for current user; non-empty for system daemon
	Group      string // optional primary group (e.g. staff on macOS)
	HomeDir    string // optional explicit HOME for headless LaunchDaemon / systemd
	TmpDir     string // optional explicit TMPDIR (e.g. inside an APFS quota volume)
	SystemWide bool
}

// ProbeToolchains checks availability and version strings of common remote tools.
func ProbeToolchains() map[string]string {
	tools := []struct {
		name string
		args []string
	}{
		{"git", []string{"--version"}},
		{"ffmpeg", []string{"-version"}},
		{"ffprobe", []string{"-version"}},
		{"node", []string{"-v"}},
		{"python3", []string{"--version"}},
		{"go", []string{"version"}},
		{"cargo", []string{"--version"}},
		{"docker", []string{"--version"}},
		{"nix", []string{"--version"}},
		{"xcodebuild", []string{"-version"}},
	}
	found := make(map[string]string)
	for _, t := range tools {
		bin, err := exec.LookPath(t.name)
		if err != nil {
			continue
		}
		out, err := exec.Command(bin, t.args...).Output()
		if err != nil {
			found[t.name] = bin
			continue
		}
		line := strings.TrimSpace(strings.SplitN(string(out), "\n", 2)[0])
		if line == "" {
			line = bin
		}
		found[t.name] = line
	}
	return found
}

// ProbeTailscaleKey inspects `tailscale status --json` to warn before 180-day key expiry.
func ProbeTailscaleKey() *protocol.TailscaleKeyInfo {
	bin, err := exec.LookPath("tailscale")
	if err != nil {
		return nil
	}
	out, err := exec.Command(bin, "status", "--json").Output()
	if err != nil {
		return nil
	}
	var parsed struct {
		Self struct {
			DNSName   string `json:"DNSName"`
			KeyExpiry string `json:"KeyExpiry"`
		} `json:"Self"`
	}
	if err := json.Unmarshal(out, &parsed); err != nil {
		return nil
	}
	info := &protocol.TailscaleKeyInfo{
		DNSName: strings.TrimSuffix(parsed.Self.DNSName, "."),
	}
	if parsed.Self.KeyExpiry != "" {
		if t, err := time.Parse(time.RFC3339, parsed.Self.KeyExpiry); err == nil && t.Year() > 1 {
			info.ExpiresAt = t.Unix()
			rem := int64(time.Until(t).Seconds())
			info.ExpiringIn = rem
			if rem < 14*24*3600 {
				info.Warning = "Tailscale node key expires within 14 days; disable key expiry for unattended nodes."
			}
		}
	}
	return info
}

// OSName returns the Go GOOS identifier.
func OSName() string { return runtime.GOOS }

// ArchName returns the Go GOARCH identifier.
func ArchName() string { return runtime.GOARCH }
