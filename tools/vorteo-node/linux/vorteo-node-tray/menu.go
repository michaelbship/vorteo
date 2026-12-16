package main

import (
	"fmt"
	"strings"

	"github.com/godbus/dbus/v5"
)

const (
	menuIDRoot           int32 = 0
	menuIDHeader         int32 = 1
	menuIDHost           int32 = 2
	menuIDSep1           int32 = 3
	menuIDTogglePause    int32 = 4
	menuIDSep2           int32 = 5
	menuIDJobs           int32 = 6
	menuIDLoad           int32 = 7
	menuIDMemory         int32 = 8
	menuIDDisk           int32 = 9
	menuIDPower          int32 = 10
	menuIDSep3           int32 = 11
	menuIDPrefBattery    int32 = 12
	menuIDPrefFollowHost int32 = 13
	menuIDPrefAutoStart  int32 = 14
	menuIDPrefTrayLogin  int32 = 15
	menuIDSep4           int32 = 16
	menuIDCopyHostname   int32 = 17
	menuIDRestartNode    int32 = 19
	menuIDQuitAll        int32 = 20
	menuIDMonitor        int32 = 21
	menuIDPrefAwake      int32 = 22
)

// MenuLayoutItem matches the com.canonical.dbusmenu layout tuple `(ia{sv}av)`.
type MenuLayoutItem struct {
	ID       int32
	Props    map[string]dbus.Variant
	Children []dbus.Variant
}

type TraySnapshot struct {
	PanelAvailable   bool
	ActionError      string
	DiskTotal        int64
	Awake            bool
	Hostname         string
	Status           *LocalStatusResponse
	DaemonError      string
	SystemdAutoStart bool
	TrayAutoStart    bool
	Toast            string
	// DialogHelper is whether zenity or kdialog exists, so an action can be confirmed.
	DialogHelper bool
}

func formatAgo(sec int64) string {
	if sec < 0 {
		return "just now"
	}
	if sec < 60 {
		return fmt.Sprintf("%ds ago", sec)
	}
	m := sec / 60
	s := sec % 60
	if m < 60 {
		return fmt.Sprintf("%dm %ds ago", m, s)
	}
	h := m / 60
	return fmt.Sprintf("%dh %dm ago", h, m%60)
}

func FormatTrayHeader(snap TraySnapshot) string {
	if snap.Status == nil {
		return "Vorteo Node · Offline"
	}
	s := snap.Status
	name := s.Name
	if name == "" {
		name = "Vorteo Node"
	}
	state := "Ready"
	switch {
	case s.updating():
		state = "Updating"
	case s.LocalPaused:
		state = "Paused"
	case s.BatteryPaused:
		state = "Battery Hold"
	case s.Draining:
		state = "Draining"
	case s.ActiveJobs > 0:
		state = fmt.Sprintf("Running %d", s.ActiveJobs)
	}
	return fmt.Sprintf("%s (%s) · %s", name, s.Version, state)
}

func FormatHostLine(snap TraySnapshot) string {
	if snap.Status == nil {
		if snap.DaemonError != "" {
			return "Daemon unreachable"
		}
		return "Connecting to daemon..."
	}
	if len(snap.Status.Peers) == 0 {
		return "Host: Not linked yet"
	}
	p := snap.Status.Peers[0]
	label := p.Label
	if label == "" {
		label = p.HostID
	}
	if p.Connected {
		return fmt.Sprintf("Host: %s · Connected (last ping %s)", label, formatAgo(p.LastSeenAgoSec))
	}
	if p.LastSeenAt > 0 {
		return fmt.Sprintf("Host: %s · Idle (last ping %s)", label, formatAgo(p.LastSeenAgoSec))
	}
	return fmt.Sprintf("Host: %s · Waiting", label)
}

func FormatPowerLine(s *LocalStatusResponse) string {
	if s == nil {
		return "Power: —"
	}
	base := "AC"
	if s.Power.HasBattery {
		if s.Power.OnBattery {
			base = fmt.Sprintf("Battery (%d%%)", s.Power.BatteryPercent)
		} else {
			base = fmt.Sprintf("AC (%d%%)", s.Power.BatteryPercent)
		}
	}
	if s.BatteryPaused {
		return "Power: " + base + " · Holding queued jobs"
	}
	return "Power: " + base
}

func boolToggleState(v bool) int32 {
	if v {
		return 1
	}
	return 0
}

func infoItem(id int32, label string) MenuLayoutItem {
	return MenuLayoutItem{
		ID: id,
		Props: map[string]dbus.Variant{
			"label":   dbus.MakeVariant(label),
			"enabled": dbus.MakeVariant(false),
		},
	}
}

func actionItem(id int32, label string, enabled bool) MenuLayoutItem {
	return MenuLayoutItem{
		ID: id,
		Props: map[string]dbus.Variant{
			"label":   dbus.MakeVariant(label),
			"enabled": dbus.MakeVariant(enabled),
		},
	}
}

func checkItem(id int32, label string, checked bool, enabled bool) MenuLayoutItem {
	return MenuLayoutItem{
		ID: id,
		Props: map[string]dbus.Variant{
			"label":        dbus.MakeVariant(label),
			"toggle-type":  dbus.MakeVariant("checkmark"),
			"toggle-state": dbus.MakeVariant(boolToggleState(checked)),
			"enabled":      dbus.MakeVariant(enabled),
		},
	}
}

func separatorItem(id int32) MenuLayoutItem {
	return MenuLayoutItem{
		ID: id,
		Props: map[string]dbus.Variant{
			"type": dbus.MakeVariant("separator"),
		},
	}
}

func BuildMenuLayout(snap TraySnapshot) MenuLayoutItem {
	s := snap.Status
	online := s != nil

	pauseLabel := "Pause Job Queue"
	if s != nil && s.LocalPaused {
		pauseLabel = "Resume Job Queue"
	}

	jobsLine := "Active / Queued: 0 / 0"
	loadLine := "System Load: unavailable"
	memLine := "Memory: unavailable"
	diskLine := "Disk: unavailable"
	if s != nil {
		jobsLine = fmt.Sprintf("Active / Queued: %d / %d (%s)", s.ActiveJobs, s.QueuedJobs, s.Profile)
		loadLine = fmt.Sprintf("System Load: %.2f (%d cores · 5m %.2f)", s.Load1, s.CPUCores, s.Load5)
		memLine = fmt.Sprintf("Memory: %.1f GiB free of %.1f GiB", float64(s.FreeMemoryMiB)/1024.0, float64(s.TotalMemoryMiB)/1024.0)
		diskLine = fmt.Sprintf("Disk: %.0f GB free", float64(s.DiskFreeBytes)/1e9)
		if snap.DiskTotal > 0 {
			if snap.DiskTotal >= 1e12 {
				diskLine += fmt.Sprintf(" of %.1f TB", float64(snap.DiskTotal)/1e12)
			} else {
				diskLine += fmt.Sprintf(" of %.0f GB", float64(snap.DiskTotal)/1e9)
			}
		}
	}

	copyLabel := "Copy Hostname"
	if snap.Toast != "" {
		copyLabel = fmt.Sprintf("Copy Hostname (%s)", strings.TrimSpace(snap.Toast))
	}

	// Restart and Quit stop the Node without waiting for jobs. With jobs running they need a
	// confirmation; on a desktop with no dialog helper there is no way to ask, so Restart is
	// unavailable and Quit closes only the tray.
	active := 0
	if s != nil {
		active = s.ActiveJobs + s.QueuedJobs
	}
	restartLabel, restartEnabled := "Restart Node", !online || !s.updating()
	if !online {
		restartLabel = "Start Node"
	}
	if active > 0 && !snap.DialogHelper {
		restartLabel = fmt.Sprintf("Restart Node (unavailable: %d job(s) running or queued)", active)
		restartEnabled = false
	}
	quitLabel := "Quit Node & Tray"
	if QuitTrayOnly(snap.DialogHelper) || !online {
		quitLabel = "Quit Tray (Node keeps running)"
	}

	followLabel := "Check for the Host’s Node release"
	follows := s != nil && s.FollowHostRelease != nil && *s.FollowHostRelease
	if follows && s.HostReleaseAvailable != "" {
		followLabel += " (install " + s.HostReleaseAvailable + " locally)"
	}
	monitor := "Open Node Monitor"
	if !snap.PanelAvailable {
		monitor = "Monitor requires Python 3, GTK 3 and PyGObject"
	}
	awakeLabel := "Keep awake on AC power"
	awake := online && s.KeepAwakeOnAC != nil && *s.KeepAwakeOnAC
	if awake && !s.Power.OnBattery && !snap.Awake {
		awakeLabel += " (idle lock unavailable)"
	}
	items := []MenuLayoutItem{
		actionItem(menuIDMonitor, monitor, snap.PanelAvailable),
		infoItem(menuIDHeader, FormatTrayHeader(snap)),
		infoItem(menuIDHost, FormatHostLine(snap)),
		separatorItem(menuIDSep1),
		actionItem(menuIDTogglePause, pauseLabel, online),
		separatorItem(menuIDSep2),
		infoItem(menuIDJobs, jobsLine),
		infoItem(menuIDLoad, loadLine),
		infoItem(menuIDMemory, memLine),
		infoItem(menuIDDisk, diskLine),
		infoItem(menuIDPower, FormatPowerLine(s)),
		separatorItem(menuIDSep3),
		checkItem(menuIDPrefBattery, "Pause jobs on battery power", s != nil && s.PauseOnBattery, online),
		checkItem(menuIDPrefAwake, awakeLabel, awake, online && s.KeepAwakeOnAC != nil),
		checkItem(menuIDPrefFollowHost, followLabel, follows, online && s.FollowHostRelease != nil && s.CanFollowHostRelease && !s.updating()),
		checkItem(menuIDPrefAutoStart, "Auto-start Node on login (systemd)", snap.SystemdAutoStart, true),
		checkItem(menuIDPrefTrayLogin, "Open tray monitor at login", snap.TrayAutoStart, true),
		separatorItem(menuIDSep4),
		actionItem(menuIDCopyHostname, copyLabel, snap.Hostname != ""),
		actionItem(menuIDRestartNode, restartLabel, restartEnabled),
		actionItem(menuIDQuitAll, quitLabel, true),
	}

	children := make([]dbus.Variant, 0, len(items))
	for _, it := range items {
		children = append(children, dbus.MakeVariant(it))
	}
	return MenuLayoutItem{
		ID: menuIDRoot,
		Props: map[string]dbus.Variant{
			"children-display": dbus.MakeVariant("submenu"),
		},
		Children: children,
	}
}

// menuFingerprint changes exactly when the rendered menu would: it is what decides whether the
// panel is told to fetch the layout again.
func menuFingerprint(snap TraySnapshot) string {
	var b strings.Builder
	for _, child := range BuildMenuLayout(snap).Children {
		item, ok := child.Value().(MenuLayoutItem)
		if !ok {
			continue
		}
		fmt.Fprintf(&b, "%d|%v|%v|%v\n", item.ID, item.Props["label"], item.Props["enabled"], item.Props["toggle-state"])
	}
	return b.String()
}
