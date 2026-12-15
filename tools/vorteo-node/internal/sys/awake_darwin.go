//go:build darwin

package sys

import (
	"context"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// AwakeController manages a macOS `caffeinate -s -w <pid>` assertion so the Mac stays
// awake while on AC power when enabled. Because `-w <pid>` watches our own daemon PID,
// macOS automatically drops the assertion if the daemon exits unexpectedly.
type AwakeController struct {
	mu   sync.Mutex
	cmd  *exec.Cmd
	done chan struct{}
}

// NewAwakeController returns a ready AwakeController.
func NewAwakeController() *AwakeController {
	return &AwakeController{}
}

// SetActive starts or stops the AC sleep-prevention assertion. Returns whether active.
func (a *AwakeController) SetActive(want bool) bool {
	if a == nil {
		return false
	}
	a.mu.Lock()
	if !want {
		cmd := a.cmd
		done := a.done
		a.cmd = nil
		a.done = nil
		a.mu.Unlock()
		if cmd != nil && cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		if done != nil {
			<-done
		}
		InvalidateSystemPowerPolicyCache()
		return false
	}

	if a.cmd != nil && a.cmd.Process != nil {
		a.mu.Unlock()
		return true
	}

	cmd := exec.Command("/usr/bin/caffeinate", "-s", "-w", strconv.Itoa(os.Getpid()))
	if err := cmd.Start(); err != nil {
		a.mu.Unlock()
		return false
	}
	done := make(chan struct{})
	a.cmd = cmd
	a.done = done
	a.mu.Unlock()
	InvalidateSystemPowerPolicyCache()

	go func(c *exec.Cmd, ch chan struct{}) {
		_ = c.Wait()
		a.mu.Lock()
		if a.cmd == c {
			a.cmd = nil
			a.done = nil
		}
		a.mu.Unlock()
		InvalidateSystemPowerPolicyCache()
		close(ch)
	}(cmd, done)
	return true
}

// Active reports whether our caffeinate child process is currently running.
func (a *AwakeController) Active() bool {
	if a == nil {
		return false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.cmd != nil && a.cmd.Process != nil
}

// PID returns the active caffeinate child PID, or 0 if inactive.
func (a *AwakeController) PID() int {
	if a == nil {
		return 0
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.cmd == nil || a.cmd.Process == nil {
		return 0
	}
	return a.cmd.Process.Pid
}

const powerPolicyCacheTTL = 10 * time.Second

var (
	powerPolicyMu        sync.Mutex
	powerPolicyCached    SystemPowerPolicy
	powerPolicyExpiresAt time.Time
	powerPolicyCachedPID int
)

// InvalidateSystemPowerPolicyCache forces the next CollectSystemPowerPolicy call to re-read pmset.
func InvalidateSystemPowerPolicyCache() {
	powerPolicyMu.Lock()
	powerPolicyExpiresAt = time.Time{}
	powerPolicyMu.Unlock()
}

// CollectSystemPowerPolicy reads real macOS power settings (`pmset -g custom`) and kernel
// sleep assertions (`pmset -g assertions`) with a 2-second timeout and 10-second cache.
func CollectSystemPowerPolicy(ourCaffeinatePID int) SystemPowerPolicy {
	powerPolicyMu.Lock()
	if time.Now().Before(powerPolicyExpiresAt) && powerPolicyCachedPID == ourCaffeinatePID {
		out := powerPolicyCached
		powerPolicyMu.Unlock()
		return out
	}
	powerPolicyMu.Unlock()

	pol := SystemPowerPolicy{ACSleepMinutes: -1}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if out, err := exec.CommandContext(ctx, "/usr/bin/pmset", "-g", "custom").Output(); err == nil {
		acMin, acOff, powerNap := ParseDarwinPMSetCustom(string(out))
		pol.ACSleepMinutes = acMin
		pol.ACSleepDisabled = acOff
		pol.PowerNapOnAC = powerNap
	}
	ctx2, cancel2 := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel2()
	if out, err := exec.CommandContext(ctx2, "/usr/bin/pmset", "-g", "assertions").Output(); err == nil {
		verified, external := ParseDarwinPMSetAssertions(string(out), ourCaffeinatePID)
		pol.AssertionVerified = verified
		pol.ExternalAwakeHolders = external
	}

	powerPolicyMu.Lock()
	powerPolicyCached = pol
	powerPolicyCachedPID = ourCaffeinatePID
	powerPolicyExpiresAt = time.Now().Add(powerPolicyCacheTTL)
	powerPolicyMu.Unlock()
	return pol
}

// ParseDarwinPMSetCustom extracts AC Power sleep minutes, whether AC sleep is disabled (0),
// and AC powernap status from `pmset -g custom`.
func ParseDarwinPMSetCustom(raw string) (acSleepMinutes int, acSleepDisabled bool, powerNapOnAC bool) {
	acSleepMinutes = -1
	inAC := false
	for _, line := range strings.Split(raw, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasSuffix(trimmed, ":") {
			inAC = strings.EqualFold(trimmed, "AC Power:")
			continue
		}
		if !inAC {
			continue
		}
		fields := strings.Fields(trimmed)
		if len(fields) < 2 {
			continue
		}
		switch fields[0] {
		case "sleep":
			if v, err := strconv.Atoi(fields[1]); err == nil && v >= 0 {
				acSleepMinutes = v
				acSleepDisabled = v == 0
			}
		case "powernap":
			powerNapOnAC = fields[1] == "1"
		}
	}
	return acSleepMinutes, acSleepDisabled, powerNapOnAC
}

var darwinAssertionPidRE = regexp.MustCompile(`^\s*pid\s+(\d+)\(([^)]+)\):.*\bPreventSystemSleep\b`)

// ParseDarwinPMSetAssertions checks `pmset -g assertions` for whether ourCaffeinatePID holds
// a live PreventSystemSleep assertion and counts any other processes holding PreventSystemSleep.
func ParseDarwinPMSetAssertions(raw string, ourCaffeinatePID int) (verified bool, externalHolders int) {
	seenExternal := map[int]bool{}
	for _, line := range strings.Split(raw, "\n") {
		m := darwinAssertionPidRE.FindStringSubmatch(line)
		if len(m) < 3 {
			continue
		}
		pid, err := strconv.Atoi(m[1])
		if err != nil {
			continue
		}
		if ourCaffeinatePID > 0 && pid == ourCaffeinatePID {
			verified = true
		} else if !seenExternal[pid] {
			seenExternal[pid] = true
			externalHolders++
		}
	}
	return verified, externalHolders
}
