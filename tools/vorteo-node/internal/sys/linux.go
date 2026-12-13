//go:build linux

package sys

import (
	"bytes"
	"errors"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"text/template"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

// CollectTelemetry reads Linux CPU count, loadavg, /proc/meminfo, and disk free space.
func CollectTelemetry(diskPath string) protocol.TelemetrySnapshot {
	snap := protocol.TelemetrySnapshot{
		CPUCores: runtime.NumCPU(),
		Pressure: protocol.PressureGreen,
	}
	if b, err := os.ReadFile("/proc/meminfo"); err == nil {
		for _, line := range strings.Split(string(b), "\n") {
			fields := strings.Fields(line)
			if len(fields) < 2 {
				continue
			}
			valKiB, err := strconv.ParseInt(fields[1], 10, 64)
			if err != nil {
				continue
			}
			switch fields[0] {
			case "MemTotal:":
				snap.TotalMemoryMiB = valKiB / 1024
			case "MemAvailable:":
				snap.FreeMemoryMiB = valKiB / 1024
			}
		}
	}
	if b, err := os.ReadFile("/proc/loadavg"); err == nil {
		fields := strings.Fields(string(b))
		if len(fields) >= 2 {
			snap.Load1, _ = strconv.ParseFloat(fields[0], 64)
			snap.Load5, _ = strconv.ParseFloat(fields[1], 64)
		}
	}
	if free, err := FreeDiskBytes(diskPath); err == nil {
		snap.DiskFreeBytes = free
	}
	return snap
}

// FreeDiskBytes returns available bytes on the filesystem hosting path.
func FreeDiskBytes(path string) (int64, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return 0, err
	}
	return int64(st.Bavail) * int64(st.Bsize), nil
}

// LookupOSUser resolves a non-root OS account by username.
func LookupOSUser(username string) (OSUserInfo, error) {
	u, err := user.Lookup(username)
	if err != nil {
		return OSUserInfo{}, err
	}
	uid, err := strconv.ParseUint(u.Uid, 10, 32)
	if err != nil {
		return OSUserInfo{}, err
	}
	gid, err := strconv.ParseUint(u.Gid, 10, 32)
	if err != nil {
		return OSUserInfo{}, err
	}
	return OSUserInfo{
		Username: u.Username,
		UID:      uint32(uid),
		GID:      uint32(gid),
		HomeDir:  u.HomeDir,
	}, nil
}

// ConfigureCommand sets process-group isolation and optional multi-tenant OS credential switching.
func ConfigureCommand(cmd *exec.Cmd, osUser *OSUserInfo) {
	attr := &syscall.SysProcAttr{Setpgid: true}
	if osUser != nil {
		attr.Credential = &syscall.Credential{
			Uid: osUser.UID,
			Gid: osUser.GID,
		}
	}
	cmd.SysProcAttr = attr
}

// ApplyPriority adjusts POSIX nice level for a process group.
func ApplyPriority(pgid int, nice int) error {
	if pgid <= 0 {
		return nil
	}
	return syscall.Setpriority(syscall.PRIO_PGRP, pgid, nice)
}

// ApplyEfficiencyMode lowers priority on Linux (nice 19 when background, 5 otherwise).
func ApplyEfficiencyMode(pgid int, background bool) error {
	if background {
		return ApplyPriority(pgid, 19)
	}
	return ApplyPriority(pgid, 5)
}

// SignalProcessGroup sends sig to every process in the job's process group.
func SignalProcessGroup(pgid int, sig syscall.Signal) error {
	if pgid <= 0 {
		return nil
	}
	return syscall.Kill(-pgid, sig)
}

// MeasureProcessGroup sums RSS bytes and CPU seconds across all processes in pgid via /proc.
func MeasureProcessGroup(pgid int) ProcessTreeUsage {
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return ProcessTreeUsage{}
	}
	pageSize := int64(os.Getpagesize())
	const clkTck = 100.0
	var usage ProcessTreeUsage
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		pid, err := strconv.Atoi(entry.Name())
		if err != nil || pid <= 0 {
			continue
		}
		statBytes, err := os.ReadFile(filepath.Join("/proc", entry.Name(), "stat"))
		if err != nil {
			continue
		}
		// Strip comm in parentheses safely (may contain spaces).
		idx := bytes.LastIndexByte(statBytes, ')')
		if idx < 0 || idx+2 >= len(statBytes) {
			continue
		}
		fields := strings.Fields(string(statBytes[idx+2:]))
		// fields[0]=state, [1]=ppid, [2]=pgrp, [11]=utime, [12]=stime, [21]=rss
		if len(fields) < 22 {
			continue
		}
		pgrp, err := strconv.Atoi(fields[2])
		if err != nil || pgrp != pgid {
			continue
		}
		utime, _ := strconv.ParseFloat(fields[11], 64)
		stime, _ := strconv.ParseFloat(fields[12], 64)
		rssPages, _ := strconv.ParseInt(fields[21], 10, 64)
		usage.RSSBytes += rssPages * pageSize
		usage.CPUTimeSec += (utime + stime) / clkTck
		usage.ProcCount++
	}
	return usage
}

// RenderServiceUnit generates a systemd unit file (user or system-wide).
func RenderServiceUnit(spec ServiceSpec) (string, error) {
	if spec.BinaryPath == "" || spec.StateDir == "" {
		return "", errors.New("binary path and state dir are required")
	}
	const tmpl = `[Unit]
Description=Vorteo Execution Node Daemon
After=network-online.target tailscaled.service
Wants=network-online.target

[Service]
Type=simple
{{- if and .SystemWide .User }}
User={{.User}}
{{- end }}
ExecStart={{.Bin}} serve --state {{.Dir}}
Restart=always
RestartSec=5
UMask=0077

[Install]
WantedBy={{if .SystemWide}}multi-user.target{{else}}default.target{{end}}
`
	t, err := template.New("systemd").Parse(tmpl)
	if err != nil {
		return "", err
	}
	var out bytes.Buffer
	if err := t.Execute(&out, struct {
		SystemWide bool
		User       string
		Bin        string
		Dir        string
	}{spec.SystemWide, spec.User, spec.BinaryPath, spec.StateDir}); err != nil {
		return "", err
	}
	return out.String(), nil
}
