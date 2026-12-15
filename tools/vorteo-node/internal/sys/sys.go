// Package sys abstracts OS-specific telemetry, process-tree resource accounting,
// priority/throttling controls, multi-tenant OS user spawning, and service unit generation.
// MVP ships darwin and linux adapters; future OSes (e.g. windows) implement this boundary.
package sys

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

// ProcessTreeUsage sums live memory and CPU time across a job's process group / subtree.
type ProcessTreeUsage struct {
	RSSBytes   int64
	CPUTimeSec float64
	ProcCount  int
}

// PowerStatus reports whether the machine has a battery and whether it is running on battery power.
type PowerStatus struct {
	HasBattery     bool `json:"hasBattery"`
	OnBattery      bool `json:"onBattery"`
	BatteryPercent int  `json:"batteryPercent"` // 0..100 when HasBattery is true, -1 otherwise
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

func findTailscaleBinary() string {
	if bin, err := exec.LookPath("tailscale"); err == nil {
		return bin
	}
	for _, candidate := range []string{
		"/opt/homebrew/bin/tailscale",
		"/usr/local/bin/tailscale",
		"/Applications/Tailscale.app/Contents/MacOS/Tailscale",
	} {
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate
		}
	}
	return ""
}

const (
	tailscaleCacheTTL    = 60 * time.Second
	tailscaleExecTimeout = 1500 * time.Millisecond
)

var (
	tailscaleCacheMu   sync.Mutex
	tailscaleCachedAt  time.Time
	tailscaleCachedKey *protocol.TailscaleKeyInfo
	tailscaleCachedIP  string
	tailscaleNowFn     = time.Now
	tailscaleFindBinFn = findTailscaleBinary
	tailscaleExecFn    = func(ctx context.Context, bin string, args ...string) ([]byte, error) {
		return exec.CommandContext(ctx, bin, args...).Output()
	}
)

func refreshTailscaleCacheLocked() {
	now := tailscaleNowFn()
	if !tailscaleCachedAt.IsZero() && now.Sub(tailscaleCachedAt) < tailscaleCacheTTL {
		return
	}
	tailscaleCachedAt = now
	tailscaleCachedKey = nil
	tailscaleCachedIP = ""

	bin := tailscaleFindBinFn()
	if bin == "" {
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), tailscaleExecTimeout)
	defer cancel()
	if out, err := tailscaleExecFn(ctx, bin, "status", "--json"); err == nil {
		var parsed struct {
			Self struct {
				DNSName      string   `json:"DNSName"`
				KeyExpiry    string   `json:"KeyExpiry"`
				TailscaleIPs []string `json:"TailscaleIPs"`
			} `json:"Self"`
		}
		if err := json.Unmarshal(out, &parsed); err == nil {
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
			tailscaleCachedKey = info
			for _, ip := range parsed.Self.TailscaleIPs {
				if strings.Contains(ip, ".") {
					tailscaleCachedIP = strings.TrimSpace(ip)
					break
				}
			}
		}
	}

	if tailscaleCachedIP == "" && (tailscaleCachedKey == nil || tailscaleCachedKey.DNSName == "") {
		ipCtx, ipCancel := context.WithTimeout(context.Background(), tailscaleExecTimeout)
		defer ipCancel()
		if out, err := tailscaleExecFn(ipCtx, bin, "ip", "-4"); err == nil {
			for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
				ip := strings.TrimSpace(line)
				if ip != "" {
					tailscaleCachedIP = ip
					break
				}
			}
		}
	}
}

// ProbeTailscaleKey inspects `tailscale status --json` (cached 60s with 1.5s timeout)
// to warn before 180-day key expiry.
func ProbeTailscaleKey() *protocol.TailscaleKeyInfo {
	tailscaleCacheMu.Lock()
	defer tailscaleCacheMu.Unlock()
	refreshTailscaleCacheLocked()
	if tailscaleCachedKey == nil {
		return nil
	}
	cp := *tailscaleCachedKey
	return &cp
}

// TailscaleReachableHost returns the machine's Tailscale MagicDNS hostname (preferred)
// or falls back to its Tailscale IPv4 address when MagicDNS is unavailable.
// Results are cached for 60s and guarded by a 1.5s subprocess timeout.
func TailscaleReachableHost() string {
	tailscaleCacheMu.Lock()
	defer tailscaleCacheMu.Unlock()
	refreshTailscaleCacheLocked()
	if tailscaleCachedKey != nil && tailscaleCachedKey.DNSName != "" {
		return tailscaleCachedKey.DNSName
	}
	return tailscaleCachedIP
}

// ResolveReachableEndpoint replaces wildcard bind addresses (0.0.0.0:port or [::]:port)
// with the machine's Tailscale MagicDNS hostname (or Tailscale IPv4 fallback).
func ResolveReachableEndpoint(listenAddr string) string {
	if strings.HasPrefix(listenAddr, "0.0.0.0:") || strings.HasPrefix(listenAddr, "[::]:") {
		if host := TailscaleReachableHost(); host != "" {
			if idx := strings.LastIndex(listenAddr, ":"); idx >= 0 {
				return host + listenAddr[idx:]
			}
		}
	}
	return listenAddr
}

// OSName returns the Go GOOS identifier.
func OSName() string { return runtime.GOOS }

// ArchName returns the Go GOARCH identifier.
func ArchName() string { return runtime.GOARCH }
