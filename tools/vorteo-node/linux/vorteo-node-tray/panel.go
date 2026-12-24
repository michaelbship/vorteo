package main

import (
	"context"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"time"
)

// The signed tray carries its own UI source. The GTK process receives snapshots
// and sends a small set of actions over private pipes. There is no HTTP listener.
//
//go:embed monitor.py
var monitorSource string

func panelPython(ctx context.Context) string {
	if os.Getenv("DISPLAY") == "" && os.Getenv("WAYLAND_DISPLAY") == "" {
		return ""
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	// A distribution's GTK bindings generally live in its system Python.
	for _, bin := range []string{"/usr/bin/python3", "python3"} {
		probe := exec.CommandContext(ctx, bin, "-I", "-c", monitorSource, "--probe")
		if probe.Run() == nil {
			return bin
		}
	}
	return ""
}

func (a *TrayApp) togglePanel(x, y int32) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.python == "" {
		return
	}
	if a.panel != nil {
		a.dismiss()
		return
	}
	ctx, cancel := context.WithCancel(a.conn.Context())
	notices := make(chan struct{}, 1)
	a.panel = notices
	a.dismiss = cancel
	go func() {
		defer func() {
			cancel()
			a.mu.Lock()
			a.panel = nil
			a.dismiss = nil
			a.mu.Unlock()
		}()
		if err := a.runPanel(ctx, x, y, notices); err != nil && ctx.Err() == nil {
			fmt.Fprintln(os.Stderr, "vorteo-node-tray: monitor:", err)
		}
	}()
}

func (a *TrayApp) runPanel(ctx context.Context, x, y int32, notices <-chan struct{}) error {
	unit, _ := systemdUnitName()
	cmd := exec.CommandContext(ctx, a.python, "-I", "-c", monitorSource, a.stateDir, unit, strconv.Itoa(int(x)), strconv.Itoa(int(y)), base64.StdEncoding.EncodeToString(embeddedVorteoIconPNG))
	cmd.Stderr = os.Stderr
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	// Don't hold the tray lock or block D-Bus while GTK is busy drawing.
	done := make(chan struct{})
	defer close(done)
	go func() {
		enc := json.NewEncoder(in)
		for {
			a.mu.RLock()
			snap := a.snapshot
			a.mu.RUnlock()
			if enc.Encode(snap) != nil {
				return
			}
			select {
			case <-done:
				return
			case <-ctx.Done():
				return
			case <-notices:
			}
		}
	}()
	go a.refresh(ctx, true)
	dec := json.NewDecoder(out)
	for {
		var action panelAction
		if err := dec.Decode(&action); err != nil {
			in.Close()
			break
		}
		err := a.perform(ctx, action)
		a.mu.Lock()
		a.snapshot.ActionError = ""
		if err != nil {
			a.snapshot.ActionError = err.Error()
		}
		a.mu.Unlock()
		a.refresh(ctx, true)
	}
	return cmd.Wait()
}

type jobCounts struct{ Active, Queued int }

type panelAction struct {
	Action        string
	Enabled       bool
	Name          string
	Percent       int
	ConfirmedJobs *jobCounts
	JobIDs        []string
}

func (a *TrayApp) perform(ctx context.Context, action panelAction) error {
	switch action.Action {
	case "autostart":
		return SetSystemdAutoStart(action.Enabled)
	case "login":
		return SetTrayAutostart("", a.execPath, a.stateDir, action.Enabled)
	case "tray-quit":
		a.requestQuit()
		return nil
	case "copy":
		a.mu.RLock()
		hostname := a.snapshot.Hostname
		a.mu.RUnlock()
		return CopyToClipboard(hostname)
	case "start":
		_, err := systemctlUser(8*time.Second, "start")
		return err
	}
	status, err := a.client.Status(ctx)
	if err != nil {
		return err
	}
	switch action.Action {
	case "name":
		return a.client.Rename(ctx, action.Name)
	case "cancel-running":
		if status.CanCancelRunning && status.LocalPaused && len(action.JobIDs) > 0 {
			return a.client.post(ctx, "/local/cancel-running", map[string][]string{"jobIds": action.JobIDs})
		}
	case "pause":
		return a.client.SetPaused(ctx, action.Enabled)
	case "battery":
		return a.client.SetPauseOnBattery(ctx, action.Enabled)
	case "maxMemoryPercent", "maxCpuPercent", "maxDiskPercent":
		if status.ResourceCaps != nil {
			return a.client.SetResourceCap(ctx, action.Action, action.Percent)
		}
	case "awake":
		if status.KeepAwakeOnAC != nil {
			return a.client.SetKeepAwake(ctx, action.Enabled)
		}
	case "follow":
		if status.CanFollowHostRelease && status.FollowHostRelease != nil && !status.updating() {
			return a.client.SetFollowHostRelease(ctx, action.Enabled)
		}
	case "restart", "quit":
		if !confirmedStop(action, status) {
			return errors.New("Node work changed. Review the queue and try again.")
		}
		if action.Action == "restart" {
			return RestartSystemdNode()
		}
		if err := StopSystemdNode(); err != nil {
			return err
		}
		a.requestQuit()
		return nil
	}
	return errors.New("This action is unavailable on the current Node.")
}

func (s *LocalStatusResponse) updating() bool {
	return s.UpdateState == "checking" || s.UpdateState == "draining" || s.UpdateState == "applying"
}

// Never treat an earlier idle snapshot as permission to orphan newly arrived work.
func confirmedStop(action panelAction, s *LocalStatusResponse) bool {
	return !s.updating() && action.ConfirmedJobs != nil && *action.ConfirmedJobs == (jobCounts{s.ActiveJobs, s.QueuedJobs})
}
