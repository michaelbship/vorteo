//go:build darwin

package sys

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"text/template"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

// CollectTelemetry reads macOS CPU count, load average, memory, GPU, and disk free space.
func CollectTelemetry(diskPath string) protocol.TelemetrySnapshot {
	snap := protocol.TelemetrySnapshot{
		CPUCores: runtime.NumCPU(),
		Pressure: protocol.PressureGreen,
	}
	if out, err := exec.Command("/usr/sbin/sysctl", "-n", "hw.memsize").Output(); err == nil {
		if b, err := strconv.ParseInt(strings.TrimSpace(string(out)), 10, 64); err == nil {
			snap.TotalMemoryMiB = b / (1024 * 1024)
		}
	}
	snap.FreeMemoryMiB = macOSFreeMemMiB(snap.TotalMemoryMiB)
	if out, err := exec.Command("/usr/sbin/sysctl", "-n", "vm.loadavg").Output(); err == nil {
		// Format: "{ 1.23 1.45 1.67 }"
		fields := strings.Fields(strings.Trim(strings.TrimSpace(string(out)), "{}"))
		if len(fields) >= 2 {
			snap.Load1, _ = strconv.ParseFloat(fields[0], 64)
			snap.Load5, _ = strconv.ParseFloat(fields[1], 64)
		}
	}
	if out, err := exec.Command("/usr/sbin/sysctl", "-n", "machdep.cpu.brand_string").Output(); err == nil {
		brand := strings.TrimSpace(string(out))
		if brand != "" {
			snap.GPUDescription = brand + " (Unified Metal)"
		}
	}
	if free, err := FreeDiskBytes(diskPath); err == nil {
		snap.DiskFreeBytes = free
	}
	snap.VMPressure = VMPressure()
	return snap
}

// VMPressure reads native macOS XNU kern.memorystatus_vm_pressure_level.
// Level 1 = normal (green), 2 = warn (degraded), 4 = critical.
func VMPressure() protocol.PressureLevel {
	out, err := exec.Command("/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level").Output()
	if err != nil {
		return protocol.PressureGreen
	}
	level, err := strconv.Atoi(strings.TrimSpace(string(out)))
	if err != nil {
		return protocol.PressureGreen
	}
	switch {
	case level >= 4:
		return protocol.PressureCritical
	case level >= 2:
		return protocol.PressureDegraded
	default:
		return protocol.PressureGreen
	}
}

var darwinBattPercentRe = regexp.MustCompile(`(\d{1,3})%`)

// CollectPowerStatus inspects macOS power source and battery charge via pmset -g batt.
func CollectPowerStatus() PowerStatus {
	out, err := exec.Command("/usr/bin/pmset", "-g", "batt").Output()
	if err != nil {
		return PowerStatus{BatteryPercent: -1}
	}
	return ParseDarwinPMSetBatt(string(out))
}

// ParseDarwinPMSetBatt parses the text output of `pmset -g batt`.
func ParseDarwinPMSetBatt(raw string) PowerStatus {
	ps := PowerStatus{BatteryPercent: -1}
	lower := strings.ToLower(raw)
	if strings.Contains(lower, "battery power") {
		ps.OnBattery = true
	}
	for _, line := range strings.Split(raw, "\n") {
		if strings.Contains(line, "InternalBattery") {
			ps.HasBattery = true
			if m := darwinBattPercentRe.FindStringSubmatch(line); len(m) == 2 {
				if pct, err := strconv.Atoi(m[1]); err == nil && pct >= 0 && pct <= 100 {
					ps.BatteryPercent = pct
				}
			}
			break
		}
	}
	if !ps.HasBattery {
		ps.OnBattery = false
	}
	return ps
}

func macOSFreeMemMiB(totalMiB int64) int64 {
	out, err := exec.Command("/usr/bin/vm_stat").Output()
	if err != nil {
		return totalMiB / 2
	}
	pageSize := int64(16384)
	var freePages, inactivePages, speculativePages, purgeablePages int64
	for _, line := range strings.Split(string(out), "\n") {
		if strings.Contains(line, "page size of ") {
			parts := strings.Split(line, "page size of ")
			if len(parts) == 2 {
				nStr := strings.Fields(parts[1])[0]
				if n, err := strconv.ParseInt(nStr, 10, 64); err == nil && n > 0 {
					pageSize = n
				}
			}
			continue
		}
		parse := func(prefix string) (int64, bool) {
			if !strings.HasPrefix(line, prefix) {
				return 0, false
			}
			val := strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(line, prefix), "."))
			n, err := strconv.ParseInt(val, 10, 64)
			return n, err == nil
		}
		if n, ok := parse("Pages free:"); ok {
			freePages = n
		} else if n, ok := parse("Pages inactive:"); ok {
			inactivePages = n
		} else if n, ok := parse("Pages speculative:"); ok {
			speculativePages = n
		} else if n, ok := parse("Pages purgeable:"); ok {
			purgeablePages = n
		}
	}
	avail := (freePages + inactivePages + speculativePages + purgeablePages) * pageSize / (1024 * 1024)
	if avail <= 0 && totalMiB > 0 {
		return totalMiB / 2
	}
	return avail
}

// FreeDiskBytes returns available bytes for non-root users on the filesystem hosting path.
func FreeDiskBytes(path string) (int64, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return 0, err
	}
	return int64(st.Bavail) * int64(st.Bsize), nil
}

// ConfigureCommand sets process-group isolation for child execution.
func ConfigureCommand(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

// ApplyPriority adjusts POSIX nice level for a process group.
func ApplyPriority(pgid int, nice int) error {
	if pgid <= 0 {
		return nil
	}
	return syscall.Setpriority(syscall.PRIO_PGRP, pgid, nice)
}

// ApplyEfficiencyMode moves a process group to background/E-cores via macOS taskpolicy.
func ApplyEfficiencyMode(pgid int, background bool) error {
	if pgid <= 0 {
		return nil
	}
	pids := listGroupPIDs(pgid)
	flag := "-B"
	if background {
		flag = "-b"
	}
	var lastErr error
	for _, pid := range pids {
		if err := exec.Command("/usr/sbin/taskpolicy", flag, "-p", strconv.Itoa(pid)).Run(); err != nil {
			lastErr = err
		}
	}
	return lastErr
}

// SignalProcessGroup sends sig to every process in the job's process group.
func SignalProcessGroup(pgid int, sig syscall.Signal) error {
	if pgid <= 0 {
		return nil
	}
	return syscall.Kill(-pgid, sig)
}

func listGroupPIDs(pgid int) []int {
	out, err := exec.Command("/bin/ps", "-eo", "pid=,pgid=").Output()
	if err != nil {
		return []int{pgid}
	}
	var pids []int
	target := strconv.Itoa(pgid)
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) == 2 && fields[1] == target {
			if p, err := strconv.Atoi(fields[0]); err == nil && p > 0 {
				pids = append(pids, p)
			}
		}
	}
	if len(pids) == 0 {
		return []int{pgid}
	}
	return pids
}

var safeUserRE = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]*$`)

// RenderServiceUnit generates a macOS launchd plist (LaunchAgent or system LaunchDaemon).
func RenderServiceUnit(spec ServiceSpec) (string, error) {
	if spec.BinaryPath == "" || spec.StateDir == "" {
		return "", errors.New("binary path and state dir are required")
	}
	if spec.User != "" && !safeUserRE.MatchString(spec.User) {
		return "", fmt.Errorf("invalid username %q", spec.User)
	}
	esc := func(s string) (string, error) {
		var b strings.Builder
		if err := xml.EscapeText(&b, []byte(s)); err != nil {
			return "", err
		}
		return b.String(), nil
	}
	binEsc, err := esc(spec.BinaryPath)
	if err != nil {
		return "", err
	}
	dirEsc, err := esc(spec.StateDir)
	if err != nil {
		return "", err
	}
	logEsc, err := esc(spec.StateDir + "/daemon.log")
	if err != nil {
		return "", err
	}
	userEsc, err := esc(spec.User)
	if err != nil {
		return "", err
	}
	groupEsc, err := esc(spec.Group)
	if err != nil {
		return "", err
	}
	homeEsc, err := esc(spec.HomeDir)
	if err != nil {
		return "", err
	}
	tmpEsc, err := esc(spec.TmpDir)
	if err != nil {
		return "", err
	}
	hasEnv := userEsc != "" || homeEsc != "" || tmpEsc != ""
	const tmpl = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.terranlabs.vorteo.node</string>
{{- if .User }}
  <key>UserName</key><string>{{.User}}</string>
{{- end }}
{{- if .Group }}
  <key>GroupName</key><string>{{.Group}}</string>
{{- end }}
{{- if .HasEnv }}
  <key>EnvironmentVariables</key>
  <dict>
{{- if .User }}
    <key>USER</key><string>{{.User}}</string>
{{- end }}
{{- if .Home }}
    <key>HOME</key><string>{{.Home}}</string>
{{- end }}
{{- if .Tmp }}
    <key>TMPDIR</key><string>{{.Tmp}}</string>
{{- end }}
  </dict>
{{- end }}
  <key>ProgramArguments</key>
  <array>
    <string>{{.Bin}}</string>
    <string>serve</string>
    <string>--state</string>
    <string>{{.Dir}}</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key><string>{{.Log}}</string>
  <key>StandardErrorPath</key><string>{{.Log}}</string>
</dict>
</plist>
`
	t, err := template.New("launchd").Parse(tmpl)
	if err != nil {
		return "", err
	}
	var out bytes.Buffer
	if err := t.Execute(&out, struct {
		User, Group, Home, Tmp, Bin, Dir, Log string
		HasEnv                                bool
	}{userEsc, groupEsc, homeEsc, tmpEsc, binEsc, dirEsc, logEsc, hasEnv}); err != nil {
		return "", err
	}
	return out.String(), nil
}

func xmlEscape(s string) string {
	var b bytes.Buffer
	_ = xml.EscapeText(&b, []byte(s))
	return b.String()
}

// IsServiceRegistered reports whether a managed macOS launchd service exists for this Worker.
func IsServiceRegistered() bool {
	return launchdTarget() != ""
}

// LaunchDetachedConfirm schedules the previous known-good binary as a separate launchd job
// so it survives `launchctl kickstart -k` on the main Worker service and can verify live health
// or roll back automatically.
func LaunchDetachedConfirm(prevBin, stateDir string) error {
	label := launchdLabel() + ".update-confirm"
	plistPath := filepath.Join(stateDir, "update-confirm.plist")
	logPath := filepath.Join(stateDir, "update-confirm.log")
	envBlock := ""
	if custom := strings.TrimSpace(os.Getenv("VORTEO_NODE_SERVICE_LABEL")); custom != "" {
		envBlock = fmt.Sprintf("  <key>EnvironmentVariables</key>\n  <dict>\n    <key>VORTEO_NODE_SERVICE_LABEL</key><string>%s</string>\n  </dict>\n", xmlEscape(custom))
	}
	plist := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>%s</string>
%s  <key>ProgramArguments</key>
  <array>
    <string>%s</string>
    <string>update</string>
    <string>confirm</string>
    <string>--state</string>
    <string>%s</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><false/>
  <key>StandardOutPath</key><string>%s</string>
  <key>StandardErrorPath</key><string>%s</string>
</dict>
</plist>
`, xmlEscape(label), envBlock, xmlEscape(prevBin), xmlEscape(stateDir), xmlEscape(logPath), xmlEscape(logPath))
	if err := os.WriteFile(plistPath, []byte(plist), 0600); err != nil {
		return fmt.Errorf("write confirm plist: %w", err)
	}
	domain := fmt.Sprintf("gui/%d", os.Getuid())
	if os.Geteuid() == 0 {
		domain = "system"
	}
	_ = exec.Command("/bin/launchctl", "bootout", domain+"/"+label).Run()
	out, err := exec.Command("/bin/launchctl", "bootstrap", domain, plistPath).CombinedOutput()
	if err != nil {
		return fmt.Errorf("launchctl bootstrap confirm helper: %w (%s)", err, strings.TrimSpace(string(out)))
	}
	return nil
}

// CleanupDetachedConfirm removes the transient confirm plist file after confirmation/rollback.
func CleanupDetachedConfirm(stateDir string) {
	_ = os.Remove(filepath.Join(stateDir, "update-confirm.plist"))
}

// RestartRegisteredService restarts the registered macOS launchd service if installed.
// Returns restarted=false when no launchd service is registered (standalone CLI install).
func RestartRegisteredService() (restarted bool, err error) {
	target := launchdTarget()
	if target == "" {
		return false, nil
	}
	out, err := exec.Command("/bin/launchctl", "kickstart", "-k", target).CombinedOutput()
	if err != nil {
		return true, fmt.Errorf("launchctl kickstart %s: %w (%s)", target, err, strings.TrimSpace(string(out)))
	}
	return true, nil
}

// CheckRegisteredServiceRunning verifies the launchd service is loaded and running.
func CheckRegisteredServiceRunning(ctx context.Context) error {
	target := launchdTarget()
	if target == "" {
		return nil
	}
	out, err := exec.CommandContext(ctx, "/bin/launchctl", "print", target).CombinedOutput()
	if err != nil {
		return fmt.Errorf("launchctl print %s: %w (%s)", target, err, strings.TrimSpace(string(out)))
	}
	text := string(out)
	if !strings.Contains(text, "state = running") {
		return fmt.Errorf("launchd service %s is not running", target)
	}
	return nil
}

func launchdLabel() string {
	if custom := strings.TrimSpace(os.Getenv("VORTEO_NODE_SERVICE_LABEL")); custom != "" {
		return custom
	}
	return "com.terranlabs.vorteo.node"
}

func launchdTarget() string {
	label := launchdLabel()
	if os.Geteuid() == 0 {
		if _, err := os.Stat("/Library/LaunchDaemons/" + label + ".plist"); err == nil {
			return "system/" + label
		}
	}
	home, _ := os.UserHomeDir()
	if home != "" {
		plist := filepath.Join(home, "Library", "LaunchAgents", label+".plist")
		if _, err := os.Stat(plist); err == nil {
			return fmt.Sprintf("gui/%d/%s", os.Getuid(), label)
		}
	}
	return ""
}
