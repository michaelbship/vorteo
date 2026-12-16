package main

import (
	"context"
	"fmt"
	"os"
	"sync"
	"time"

	"github.com/godbus/dbus/v5"
	"github.com/godbus/dbus/v5/introspect"
	"github.com/godbus/dbus/v5/prop"
)

const (
	sniObjectPath     dbus.ObjectPath = "/StatusNotifierItem"
	menuObjectPath    dbus.ObjectPath = "/MenuBar"
	sniInterface                      = "org.kde.StatusNotifierItem"
	dbusMenuInterface                 = "com.canonical.dbusmenu"
	watcherService                    = "org.kde.StatusNotifierWatcher"
	watcherObjectPath dbus.ObjectPath = "/StatusNotifierWatcher"
)

type SNIToolTip struct {
	IconName    string
	IconPixmaps []SNIPixmap
	Title       string
	Description string
}

type TrayApp struct {
	stateDir   string
	execPath   string
	client     *LocalControlClient
	conn       *dbus.Conn
	iconPixmap []SNIPixmap
	props      *prop.Properties
	menuProps  *prop.Properties

	refreshMu sync.Mutex
	stopped   bool
	inhibitor idleInhibitor
	panel     chan struct{}
	dismiss   context.CancelFunc
	python    string
	mu        sync.RWMutex
	snapshot  TraySnapshot
	revision  uint32
	lastMenu  string
	lastTip   string
	busName   string
	quitCh    chan struct{}
	quitOnce  sync.Once
}

func NewTrayApp(stateDir, execPath string) (*TrayApp, error) {
	pixmaps, err := LoadVorteoIconPixmap()
	if err != nil {
		return nil, err
	}
	return &TrayApp{
		stateDir:   stateDir,
		execPath:   execPath,
		client:     NewLocalControlClient(stateDir),
		iconPixmap: pixmaps,
		revision:   1,
		quitCh:     make(chan struct{}),
	}, nil
}

func (a *TrayApp) requestQuit() {
	a.quitOnce.Do(func() { close(a.quitCh) })
}

func (a *TrayApp) Run(ctx context.Context) error {
	conn, err := dbus.ConnectSessionBus()
	if err != nil {
		return fmt.Errorf("connect session D-Bus (desktop tray unavailable): %w", err)
	}
	defer conn.Close()
	a.conn = conn

	busName := fmt.Sprintf("org.kde.StatusNotifierItem-%d-1", os.Getpid())
	reply, err := conn.RequestName(busName, dbus.NameFlagDoNotQueue)
	if err != nil || reply != dbus.RequestNameReplyPrimaryOwner {
		return fmt.Errorf("claim D-Bus name %s: %v", busName, err)
	}
	a.busName = busName

	a.python = panelPython(ctx)
	a.snapshot.PanelAvailable = a.python != ""
	a.refresh(ctx, true)
	defer func() {
		a.refreshMu.Lock()
		a.stopped = true
		a.inhibitor.release()
		a.refreshMu.Unlock()
	}()

	if err := a.exportSNI(); err != nil {
		return err
	}
	if err := a.exportMenu(); err != nil {
		return err
	}

	// The panel's StatusNotifierWatcher (KDE, GNOME AppIndicator, Waybar, XFCE) may start after
	// the tray, or restart with the panel. Each time it gains an owner the item registers again;
	// without this the icon would be missing for the rest of the session.
	ownerChanges := make(chan *dbus.Signal, 8)
	conn.Signal(ownerChanges)
	if err := conn.AddMatchSignal(
		dbus.WithMatchInterface("org.freedesktop.DBus"),
		dbus.WithMatchMember("NameOwnerChanged"),
		dbus.WithMatchArg(0, watcherService),
	); err != nil {
		fmt.Fprintf(os.Stderr, "vorteo-node-tray: cannot watch for the tray host: %v\n", err)
	}
	a.registerWithWatcher()

	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return nil
		case <-a.quitCh:
			return nil
		case <-conn.Context().Done():
			// The session bus is gone (logout). Exit so tray.lock is released and the next
			// login's tray can start.
			return nil
		case sig := <-ownerChanges:
			if watcherAppeared(sig) {
				a.registerWithWatcher()
			}
		case <-ticker.C:
			a.refresh(ctx, false)
		}
	}
}

// watcherAppeared reports whether a NameOwnerChanged signal says the watcher gained an owner.
func watcherAppeared(sig *dbus.Signal) bool {
	if sig == nil || sig.Name != "org.freedesktop.DBus.NameOwnerChanged" || len(sig.Body) != 3 {
		return false
	}
	name, _ := sig.Body[0].(string)
	newOwner, _ := sig.Body[2].(string)
	return name == watcherService && newOwner != ""
}

func (a *TrayApp) registerWithWatcher() {
	watcher := a.conn.Object(watcherService, watcherObjectPath)
	if call := watcher.Call(watcherService+".RegisterStatusNotifierItem", 0, a.busName); call.Err != nil {
		fmt.Fprintf(os.Stderr, "vorteo-node-tray: no tray host yet (%v); will register when one appears\n", call.Err)
	}
}

// refresh re-reads the daemon status. Login and autostart state is read only when
// withAutostart is set (startup, menu open, after a click), so the 3-second status poll never
// spawns `systemctl`.
func (a *TrayApp) refresh(ctx context.Context, withAutostart bool) {
	a.refreshMu.Lock()
	defer a.refreshMu.Unlock()
	if a.stopped || ctx.Err() != nil {
		return
	}
	status, err := a.client.Status(ctx)
	if ctx.Err() != nil {
		return
	}
	awake := a.inhibitor.update(ctx, status)
	total := volumeSize(a.stateDir)
	host := status.Hostname()
	if host == "" {
		host, _ = os.Hostname()
	}
	a.mu.RLock()
	sysAuto := a.snapshot.SystemdAutoStart
	trayAuto := a.snapshot.TrayAutoStart
	a.mu.RUnlock()
	if withAutostart {
		sysAuto = IsSystemdAutoStartEnabled()
		trayAuto = IsTrayAutostartEnabled("")
	}

	a.mu.Lock()
	if err != nil {
		a.snapshot.Status = nil
		a.snapshot.DaemonError = err.Error()
	} else {
		a.snapshot.Status = status
		a.snapshot.DaemonError = ""
	}
	a.snapshot.Awake = awake
	a.snapshot.DiskTotal = total
	a.snapshot.Hostname = host
	a.snapshot.SystemdAutoStart = sysAuto
	a.snapshot.TrayAutoStart = trayAuto
	if withAutostart {
		a.snapshot.DialogHelper = HasDialogHelper()
	}
	snap := a.snapshot
	// Signals go out only when what they describe changed, not on every poll.
	menu := menuFingerprint(snap)
	tip := FormatTrayHeader(snap) + "\n" + FormatHostLine(snap)
	menuChanged := menu != a.lastMenu
	tipChanged := tip != a.lastTip
	a.lastMenu, a.lastTip = menu, tip
	if menuChanged {
		a.revision++
	}
	rev := a.revision
	if a.panel != nil {
		select {
		case a.panel <- struct{}{}:
		default:
		}
	}
	a.mu.Unlock()

	if tipChanged && a.props != nil {
		a.props.SetMust(sniInterface, "ToolTip", a.buildToolTip(snap))
	}
	if a.conn == nil {
		return
	}
	if tipChanged {
		_ = a.conn.Emit(sniObjectPath, sniInterface+".NewToolTip")
	}
	if menuChanged {
		_ = a.conn.Emit(menuObjectPath, dbusMenuInterface+".LayoutUpdated", rev, menuIDRoot)
	}
}

func (a *TrayApp) buildToolTip(snap TraySnapshot) SNIToolTip {
	return SNIToolTip{
		IconName:    "",
		IconPixmaps: a.iconPixmap,
		Title:       FormatTrayHeader(snap),
		Description: FormatHostLine(snap),
	}
}

// --- org.kde.StatusNotifierItem methods ---
func (a *TrayApp) Activate(x, y int32) *dbus.Error          { a.togglePanel(x, y); return nil }
func (a *TrayApp) SecondaryActivate(x, y int32) *dbus.Error { return nil }
func (a *TrayApp) ContextMenu(x, y int32) *dbus.Error       { return nil }
func (a *TrayApp) Scroll(delta int32, orientation string) *dbus.Error {
	return nil
}

func (a *TrayApp) exportSNI() error {
	a.mu.RLock()
	snap := a.snapshot
	a.mu.RUnlock()

	propsSpec := map[string]map[string]*prop.Prop{
		sniInterface: {
			"Category":   {Value: "ApplicationStatus", Writable: false, Emit: prop.EmitTrue},
			"Id":         {Value: "vorteo-node-tray", Writable: false, Emit: prop.EmitTrue},
			"Title":      {Value: "Vorteo Node", Writable: false, Emit: prop.EmitTrue},
			"Status":     {Value: "Active", Writable: false, Emit: prop.EmitTrue},
			"WindowId":   {Value: int32(0), Writable: false, Emit: prop.EmitFalse},
			"ItemIsMenu": {Value: !snap.PanelAvailable, Writable: false, Emit: prop.EmitFalse},
			"Menu":       {Value: menuObjectPath, Writable: false, Emit: prop.EmitFalse},
			"IconName":   {Value: "", Writable: false, Emit: prop.EmitTrue},
			"IconPixmap": {Value: a.iconPixmap, Writable: false, Emit: prop.EmitTrue},
			"ToolTip":    {Value: a.buildToolTip(snap), Writable: false, Emit: prop.EmitTrue},
		},
	}
	props, err := prop.Export(a.conn, sniObjectPath, propsSpec)
	if err != nil {
		return err
	}
	a.props = props
	if err := a.conn.Export(a, sniObjectPath, sniInterface); err != nil {
		return err
	}

	node := &introspect.Node{
		Name: string(sniObjectPath),
		Interfaces: []introspect.Interface{
			introspect.IntrospectData,
			prop.IntrospectData,
			{
				Name:       sniInterface,
				Methods:    introspect.Methods(a),
				Properties: props.Introspection(sniInterface),
			},
		},
	}
	return a.conn.Export(introspect.NewIntrospectable(node), sniObjectPath, "org.freedesktop.DBus.Introspectable")
}

// --- com.canonical.dbusmenu handler ---
type dbusMenuHandler struct {
	app *TrayApp
}

func (m *dbusMenuHandler) GetLayout(parentID int32, recursionDepth int32, propertyNames []string) (uint32, MenuLayoutItem, *dbus.Error) {
	m.app.mu.RLock()
	rev := m.app.revision
	snap := m.app.snapshot
	m.app.mu.RUnlock()
	return rev, BuildMenuLayout(snap), nil
}

func (m *dbusMenuHandler) GetGroupProperties(ids []int32, propertyNames []string) ([]struct {
	ID    int32
	Props map[string]dbus.Variant
}, *dbus.Error) {
	m.app.mu.RLock()
	snap := m.app.snapshot
	m.app.mu.RUnlock()
	layout := BuildMenuLayout(snap)
	want := map[int32]bool{}
	for _, id := range ids {
		want[id] = true
	}
	var out []struct {
		ID    int32
		Props map[string]dbus.Variant
	}
	for _, childVar := range layout.Children {
		if item, ok := childVar.Value().(MenuLayoutItem); ok {
			if len(want) == 0 || want[item.ID] {
				out = append(out, struct {
					ID    int32
					Props map[string]dbus.Variant
				}{ID: item.ID, Props: item.Props})
			}
		}
	}
	return out, nil
}

func (m *dbusMenuHandler) GetProperty(id int32, name string) (dbus.Variant, *dbus.Error) {
	return dbus.MakeVariant(""), nil
}

func (m *dbusMenuHandler) AboutToShow(id int32) (bool, *dbus.Error) {
	go m.app.refresh(context.Background(), true)
	return true, nil
}

func (m *dbusMenuHandler) Event(id int32, eventID string, data dbus.Variant, timestamp uint32) *dbus.Error {
	if eventID != "clicked" {
		return nil
	}
	go m.app.handleMenuClick(id)
	return nil
}

func (a *TrayApp) handleMenuClick(id int32) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	a.mu.RLock()
	snap := a.snapshot
	a.mu.RUnlock()

	switch id {
	case menuIDMonitor:
		a.togglePanel(-1, -1)
		return
	case menuIDPrefAwake:
		if snap.Status == nil || snap.Status.KeepAwakeOnAC == nil {
			return
		}
		_ = a.client.SetKeepAwake(ctx, !*snap.Status.KeepAwakeOnAC)
	case menuIDTogglePause:
		if snap.Status == nil {
			return
		}
		_ = a.client.SetPaused(ctx, !snap.Status.LocalPaused)
	case menuIDPrefBattery:
		if snap.Status == nil {
			return
		}
		_ = a.client.SetPauseOnBattery(ctx, !snap.Status.PauseOnBattery)
	case menuIDPrefFollowHost:
		if snap.Status == nil || snap.Status.FollowHostRelease == nil || !snap.Status.CanFollowHostRelease || snap.Status.updating() {
			return
		}
		_ = a.client.SetFollowHostRelease(ctx, !*snap.Status.FollowHostRelease)
	case menuIDPrefAutoStart:
		_ = SetSystemdAutoStart(!snap.SystemdAutoStart)
	case menuIDPrefTrayLogin:
		_ = SetTrayAutostart("", a.execPath, a.stateDir, !snap.TrayAutoStart)
	case menuIDCopyHostname:
		if snap.Hostname != "" {
			if err := CopyToClipboard(snap.Hostname); err == nil {
				a.mu.Lock()
				a.snapshot.Toast = "Copied"
				a.mu.Unlock()
				time.AfterFunc(2*time.Second, func() {
					a.mu.Lock()
					a.snapshot.Toast = ""
					a.mu.Unlock()
					a.refresh(context.Background(), false)
				})
			}
		}
	case menuIDRestartNode:
		if !restartAllowed(snap, ConfirmRestartWithJobs) {
			return
		}
		if snap.Status == nil {
			_, _ = systemctlUser(8*time.Second, "start")
		} else {
			_ = a.perform(ctx, panelAction{Action: "restart", ConfirmedJobs: &jobCounts{snap.Status.ActiveJobs, snap.Status.QueuedJobs}})
		}
	case menuIDQuitAll:
		// With no dialog helper nothing can be confirmed, so only the tray closes.
		if QuitTrayOnly(HasDialogHelper()) || snap.Status == nil {
			a.requestQuit()
			return
		}
		if !ConfirmQuit(snap.Status.ActiveJobs + snap.Status.QueuedJobs) {
			return
		}
		// The daemon has no local quit endpoint; stop the user service the installer registered.
		_ = a.perform(ctx, panelAction{Action: "quit", ConfirmedJobs: &jobCounts{snap.Status.ActiveJobs, snap.Status.QueuedJobs}})
		return
	}
	a.refresh(ctx, true)
}

func (a *TrayApp) exportMenu() error {
	handler := &dbusMenuHandler{app: a}
	if err := a.conn.Export(handler, menuObjectPath, dbusMenuInterface); err != nil {
		return err
	}
	propsSpec := map[string]map[string]*prop.Prop{
		dbusMenuInterface: {
			"Version":       {Value: uint32(3), Writable: false, Emit: prop.EmitFalse},
			"TextDirection": {Value: "ltr", Writable: false, Emit: prop.EmitFalse},
			"Status":        {Value: "normal", Writable: false, Emit: prop.EmitFalse},
			"IconThemePath": {Value: []string{}, Writable: false, Emit: prop.EmitFalse},
		},
	}
	props, err := prop.Export(a.conn, menuObjectPath, propsSpec)
	if err != nil {
		return err
	}
	a.menuProps = props

	node := &introspect.Node{
		Name: string(menuObjectPath),
		Interfaces: []introspect.Interface{
			introspect.IntrospectData,
			prop.IntrospectData,
			{
				Name:       dbusMenuInterface,
				Methods:    introspect.Methods(handler),
				Properties: props.Introspection(dbusMenuInterface),
			},
		},
	}
	return a.conn.Export(introspect.NewIntrospectable(node), menuObjectPath, "org.freedesktop.DBus.Introspectable")
}

// restartAllowed: a restart with jobs running goes ahead only on an explicit yes. With no jobs
// there is nothing to orphan and no question to ask.
func restartAllowed(snap TraySnapshot, confirmWithJobs func(active int) bool) bool {
	if snap.Status == nil || snap.Status.ActiveJobs+snap.Status.QueuedJobs == 0 {
		return true
	}
	return confirmWithJobs(snap.Status.ActiveJobs + snap.Status.QueuedJobs)
}
