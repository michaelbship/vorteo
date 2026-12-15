//go:build darwin

package sys

import (
	"os"
	"os/exec"
	"strconv"
	"sync"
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

	go func(c *exec.Cmd, ch chan struct{}) {
		_ = c.Wait()
		a.mu.Lock()
		if a.cmd == c {
			a.cmd = nil
			a.done = nil
		}
		a.mu.Unlock()
		close(ch)
	}(cmd, done)
	return true
}

// Active reports whether a sleep-prevention assertion is currently held.
func (a *AwakeController) Active() bool {
	if a == nil {
		return false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.cmd != nil && a.cmd.Process != nil
}
