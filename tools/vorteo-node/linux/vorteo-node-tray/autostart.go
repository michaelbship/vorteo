package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const (
	systemdUnitName     = "vorteo-node.service"
	autostartFileName   = "vorteo-node-tray.desktop"
	desktopEntryVersion = "1.0"
)

func autostartDesktopPath(configHome string) string {
	if configHome == "" {
		if xdg := os.Getenv("XDG_CONFIG_HOME"); xdg != "" {
			configHome = xdg
		} else if home, err := os.UserHomeDir(); err == nil {
			configHome = filepath.Join(home, ".config")
		}
	}
	return filepath.Join(configHome, "autostart", autostartFileName)
}

func RenderAutostartDesktopEntry(execPath, stateDir string) string {
	cmd := quoteDesktopExecArg(execPath)
	if stateDir != "" {
		cmd = fmt.Sprintf("%s --state %s", cmd, quoteDesktopExecArg(stateDir))
	}
	return fmt.Sprintf(`[Desktop Entry]
Type=Application
Version=%s
Name=Vorteo Node
Comment=Monitor and control the local Vorteo Node execution daemon
Exec=%s
Terminal=false
X-GNOME-Autostart-enabled=true
Categories=Development;System;
`, desktopEntryVersion, cmd)
}

// quoteDesktopExecArg quotes one Exec argument per the Desktop Entry Specification so paths
// containing spaces or shell-significant characters stay a single argument.
func quoteDesktopExecArg(arg string) string {
	if !strings.ContainsAny(arg, " \t\n\"'\\><~|&;$*?#()`%") {
		return arg
	}
	r := strings.NewReplacer(`\`, `\\`, `"`, `\"`, "`", "\\`", `$`, `\$`, `%`, `%%`)
	return `"` + r.Replace(arg) + `"`
}

func IsTrayAutostartEnabled(configHome string) bool {
	data, err := os.ReadFile(autostartDesktopPath(configHome))
	if err != nil {
		return false
	}
	for _, line := range strings.Split(string(data), "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.EqualFold(trimmed, "Hidden=true") || strings.EqualFold(trimmed, "X-GNOME-Autostart-enabled=false") {
			return false
		}
	}
	return true
}

func SetTrayAutostart(configHome, execPath, stateDir string, enabled bool) error {
	path := autostartDesktopPath(configHome)
	if !enabled {
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	content := RenderAutostartDesktopEntry(execPath, stateDir)
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(content), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func IsSystemdAutoStartEnabled() bool {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "systemctl", "--user", "is-enabled", systemdUnitName).Output()
	if err != nil {
		return false
	}
	return strings.TrimSpace(string(out)) == "enabled"
}

// SetSystemdAutoStart toggles user-session autostart without stopping the running daemon.
func SetSystemdAutoStart(enabled bool) error {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	action := "disable"
	if enabled {
		action = "enable"
	}
	return exec.CommandContext(ctx, "systemctl", "--user", action, systemdUnitName).Run()
}

func RestartSystemdNode() error {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, "systemctl", "--user", "restart", systemdUnitName).Run()
}

func StopSystemdNode() error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, "systemctl", "--user", "stop", systemdUnitName).Run()
}

func CopyToClipboard(text string) error {
	if text == "" {
		return fmt.Errorf("nothing to copy")
	}
	candidates := [][]string{
		{"wl-copy"},
		{"xclip", "-selection", "clipboard"},
		{"xsel", "--clipboard", "--input"},
	}
	for _, argv := range candidates {
		bin, err := exec.LookPath(argv[0])
		if err != nil {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		cmd := exec.CommandContext(ctx, bin, argv[1:]...)
		cmd.Stdin = strings.NewReader(text)
		err = cmd.Run()
		cancel()
		if err == nil {
			return nil
		}
	}
	return fmt.Errorf("no clipboard utility (wl-copy, xclip, or xsel) found")
}

// confirm asks a yes/no question via zenity or kdialog. When neither helper is installed it
// returns true so the action stays available on minimal desktops.
func confirm(title, msg, okLabel string) bool {
	if bin, err := exec.LookPath("zenity"); err == nil {
		err := exec.Command(bin, "--question", "--title="+title, "--text="+msg, "--ok-label="+okLabel, "--cancel-label=Cancel").Run()
		return err == nil
	}
	if bin, err := exec.LookPath("kdialog"); err == nil {
		err := exec.Command(bin, "--title", title, "--yesno", msg).Run()
		return err == nil
	}
	return true
}

func ConfirmQuit() bool {
	return confirm("Quit Vorteo Node", "Quit Vorteo Node? This stops both the tray monitor and the background Vorteo Node service.", "Quit Node & Tray")
}

// ConfirmRestartWithJobs warns that a restart does not wait for running jobs.
func ConfirmRestartWithJobs(active int) bool {
	return confirm("Restart Vorteo Node", fmt.Sprintf("Restart Vorteo Node while %d job(s) are running? Restarting does not wait for them and their results are not reported to the Host.", active), "Restart Anyway")
}
