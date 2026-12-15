package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const (
	autostartFileName   = "vorteo-node-tray.desktop"
	desktopEntryVersion = "1.0"
)

var validUnitRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}$`)

// systemdUnitName is the user unit the tray controls: the installer's default, or the one named
// by VORTEO_NODE_SERVICE_LABEL, by the same rule the daemon applies. An invalid label is an
// error; the tray then refuses to run systemctl rather than act on the default unit.
func systemdUnitName() (string, error) {
	custom := strings.TrimSpace(os.Getenv("VORTEO_NODE_SERVICE_LABEL"))
	if custom == "" {
		return "vorteo-node.service", nil
	}
	if !validUnitRE.MatchString(custom) {
		return "", fmt.Errorf("invalid VORTEO_NODE_SERVICE_LABEL %q", custom)
	}
	if strings.HasSuffix(custom, ".service") {
		return custom, nil
	}
	return custom + ".service", nil
}

func systemctlUser(timeout time.Duration, action string) ([]byte, error) {
	unit, err := systemdUnitName()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	return exec.CommandContext(ctx, "systemctl", "--user", action, unit).Output()
}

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
	out, err := systemctlUser(2*time.Second, "is-enabled")
	if err != nil {
		return false
	}
	return strings.TrimSpace(string(out)) == "enabled"
}

// SetSystemdAutoStart toggles user-session autostart without stopping the running daemon.
func SetSystemdAutoStart(enabled bool) error {
	action := "disable"
	if enabled {
		action = "enable"
	}
	_, err := systemctlUser(4*time.Second, action)
	return err
}

func RestartSystemdNode() error {
	_, err := systemctlUser(8*time.Second, "restart")
	return err
}

func StopSystemdNode() error {
	_, err := systemctlUser(5*time.Second, "stop")
	return err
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

// HasDialogHelper reports whether a yes/no question can be put to the user at all.
func HasDialogHelper() bool {
	if _, err := exec.LookPath("zenity"); err == nil {
		return true
	}
	_, err := exec.LookPath("kdialog")
	return err == nil
}

// confirm asks a yes/no question via zenity or kdialog. With neither installed nothing was
// asked, so the answer is no: an action that needs confirming is never taken on a guess.
func confirm(title, msg, okLabel string) bool {
	if bin, err := exec.LookPath("zenity"); err == nil {
		err := exec.Command(bin, "--question", "--title="+title, "--text="+msg, "--ok-label="+okLabel, "--cancel-label=Cancel").Run()
		return err == nil
	}
	if bin, err := exec.LookPath("kdialog"); err == nil {
		err := exec.Command(bin, "--title", title, "--yesno", msg).Run()
		return err == nil
	}
	return false
}

func orphanWarning(active int) string {
	return fmt.Sprintf("%d job(s) are running. Stopping or restarting the Node does not wait for them: their processes keep running unsupervised, their results never reach the Host, and queued jobs are dropped.", active)
}

// ConfirmQuit asks before stopping the Node service, naming running jobs when there are any.
func ConfirmQuit(active int) bool {
	msg := "Quit Vorteo Node? This stops both the tray monitor and the background Vorteo Node service."
	if active > 0 {
		msg += "\n\n" + orphanWarning(active)
	}
	return confirm("Quit Vorteo Node", msg, "Quit Node & Tray")
}

// ConfirmRestartWithJobs warns that a restart does not wait for running jobs.
func ConfirmRestartWithJobs(active int) bool {
	return confirm("Restart Vorteo Node", "Restart Vorteo Node? "+orphanWarning(active), "Restart Anyway")
}

// QuitTrayOnly reports whether Quit can only close the tray: with no way to ask, the Node
// service is left running.
func QuitTrayOnly(dialogHelper bool) bool { return !dialogHelper }
