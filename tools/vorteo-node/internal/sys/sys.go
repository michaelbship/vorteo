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
	// ACOnline requires positive supply evidence. The scheduler still uses OnBattery.
	ACOnline       bool   `json:"-"`
	ChargeState    string `json:"chargeState,omitempty"`
	HasBattery     bool   `json:"hasBattery"`
	OnBattery      bool   `json:"onBattery"`
	BatteryPercent int    `json:"batteryPercent"` // 0..100 when HasBattery is true, -1 otherwise
	// Unknown is set when the power source probe failed or timed out. Callers must keep their
	// last known state instead of treating the zero value as "on AC power".
	Unknown bool `json:"unknown,omitempty"`
}

// NodePower omits stale charge readings even when the scheduler retains a pause.
func (p PowerStatus) NodePower(paused bool) *protocol.NodePower {
	info := &protocol.NodePower{Source: "unknown", BatteryPaused: paused}
	if p.Unknown {
		return info
	}
	switch {
	case p.ACOnline && !p.OnBattery:
		info.Source = "ac"
	case p.OnBattery && !p.ACOnline:
		info.Source = "battery"
	}
	if p.HasBattery {
		info.ChargeState = p.ChargeState
		if p.BatteryPercent >= 0 && p.BatteryPercent <= 100 {
			info.BatteryPercent = &p.BatteryPercent
		}
	}
	return info
}

// SystemPowerPolicy summarizes host sleep settings and active sleep-prevention assertions
// (e.g. macOS `pmset -g custom` and `pmset -g assertions`) so companions report real OS state.
type SystemPowerPolicy struct {
	ACSleepDisabled bool `json:"acSleepDisabled"`        // AC Power: sleep == 0 in OS power settings
	ACSleepMinutes  int  `json:"acSleepMinutes"`         // -1 unknown, 0 never, >0 minutes
	PowerNapOnAC    bool `json:"powerNapOnAC,omitempty"` // AC Power: powernap == 1
	// ExternalAwakeHolders counts other processes holding PreventSystemSleep or
	// PreventUserIdleSystemSleep, excluding this node's own caffeinate child.
	ExternalAwakeHolders     int      `json:"externalAwakeHolders,omitempty"`
	ExternalAwakeHolderNames []string `json:"externalAwakeHolderNames,omitempty"` // up to 5 process names
	SleepDisabled            bool     `json:"sleepDisabled,omitempty"`            // `pmset -g` SleepDisabled 1 (pmset disablesleep)
	AssertionVerified        bool     `json:"assertionVerified"`                  // our caffeinate PID verified in pmset -g assertions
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
	tailscaleNegCacheTTL = 5 * time.Second
	tailscaleExecTimeout = 1500 * time.Millisecond
)

var (
	tailscaleCacheMu   sync.Mutex
	tailscaleExpiresAt time.Time
	tailscaleCachedKey *protocol.TailscaleKeyInfo
	tailscaleCachedIP  string
	tailscaleProbing   bool
	tailscaleWaitCh    chan struct{}
	tailscaleNowFn     = time.Now
	tailscaleFindBinFn = findTailscaleBinary
	tailscaleExecFn    = func(ctx context.Context, bin string, args ...string) ([]byte, error) {
		return exec.CommandContext(ctx, bin, args...).Output()
	}
)

// getTailscaleCached returns cached Tailscale metadata without holding tailscaleCacheMu
// across subprocess execution. Failed or timed-out probes use a short negative TTL (5s)
// so transient errors do not blank the reachable endpoint for a full 60s.
func getTailscaleCached() (*protocol.TailscaleKeyInfo, string) {
	for {
		tailscaleCacheMu.Lock()
		now := tailscaleNowFn()
		if !tailscaleExpiresAt.IsZero() && now.Before(tailscaleExpiresAt) {
			var keyCopy *protocol.TailscaleKeyInfo
			if tailscaleCachedKey != nil {
				cp := *tailscaleCachedKey
				keyCopy = &cp
			}
			ip := tailscaleCachedIP
			tailscaleCacheMu.Unlock()
			return keyCopy, ip
		}
		if tailscaleProbing {
			ch := tailscaleWaitCh
			tailscaleCacheMu.Unlock()
			<-ch
			continue
		}
		tailscaleProbing = true
		ch := make(chan struct{})
		tailscaleWaitCh = ch
		findBin := tailscaleFindBinFn
		execFn := tailscaleExecFn
		tailscaleCacheMu.Unlock()

		var (
			key       *protocol.TailscaleKeyInfo
			ip        string
			completed bool
		)
		func() {
			defer func() {
				if !completed {
					tailscaleCacheMu.Lock()
					tailscaleProbing = false
					close(ch)
					tailscaleCacheMu.Unlock()
				}
			}()
			key, ip = probeTailscaleLive(findBin, execFn)
			completed = true
		}()

		tailscaleCacheMu.Lock()
		finishNow := tailscaleNowFn()
		ttl := tailscaleNegCacheTTL
		if (key != nil && key.DNSName != "") || ip != "" {
			ttl = tailscaleCacheTTL
		}
		tailscaleCachedKey = key
		tailscaleCachedIP = ip
		tailscaleExpiresAt = finishNow.Add(ttl)
		tailscaleProbing = false
		close(ch)
		var keyCopy *protocol.TailscaleKeyInfo
		if key != nil {
			cp := *key
			keyCopy = &cp
		}
		tailscaleCacheMu.Unlock()
		return keyCopy, ip
	}
}

func probeTailscaleLive(
	findBin func() string,
	execFn func(ctx context.Context, bin string, args ...string) ([]byte, error),
) (*protocol.TailscaleKeyInfo, string) {
	bin := findBin()
	if bin == "" {
		return nil, ""
	}
	var cachedKey *protocol.TailscaleKeyInfo
	var cachedIP string

	ctx, cancel := context.WithTimeout(context.Background(), tailscaleExecTimeout)
	defer cancel()
	if out, err := execFn(ctx, bin, "status", "--json"); err == nil {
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
			cachedKey = info
			for _, ip := range parsed.Self.TailscaleIPs {
				if strings.Contains(ip, ".") {
					cachedIP = strings.TrimSpace(ip)
					break
				}
			}
		}
	}

	if cachedIP == "" && (cachedKey == nil || cachedKey.DNSName == "") {
		ipCtx, ipCancel := context.WithTimeout(context.Background(), tailscaleExecTimeout)
		defer ipCancel()
		if out, err := execFn(ipCtx, bin, "ip", "-4"); err == nil {
			for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
				ip := strings.TrimSpace(line)
				if ip != "" {
					cachedIP = ip
					break
				}
			}
		}
	}
	return cachedKey, cachedIP
}

// ProbeTailscaleKey inspects `tailscale status --json` (cached 60s with 1.5s timeout)
// to warn before 180-day key expiry.
func ProbeTailscaleKey() *protocol.TailscaleKeyInfo {
	key, _ := getTailscaleCached()
	return key
}

// TailscaleReachableHost returns the machine's Tailscale MagicDNS hostname (preferred)
// or falls back to its Tailscale IPv4 address when MagicDNS is unavailable.
// Results are cached for 60s (5s negative TTL on failure) and guarded by a 1.5s timeout.
func TailscaleReachableHost() string {
	key, ip := getTailscaleCached()
	if key != nil && key.DNSName != "" {
		return key.DNSName
	}
	return ip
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
