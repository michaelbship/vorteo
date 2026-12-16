package main

import (
	"context"
	"os"
	"syscall"
	"time"

	"github.com/godbus/dbus/v5"
)

func volumeSize(path string) int64 {
	var stat syscall.Statfs_t
	if syscall.Statfs(path, &stat) != nil {
		return 0
	}
	return int64(stat.Blocks) * int64(stat.Bsize)
}

// The daemon persists the owner's preference. Linux logind owns the idle
// inhibitor for exactly as long as the desktop tray holds its descriptor.
type idleInhibitor struct {
	lock  *os.File
	retry time.Time
}

func (i *idleInhibitor) release() {
	if i.lock != nil {
		i.lock.Close()
		i.lock = nil
	}
	i.retry = time.Time{}
}

func (i *idleInhibitor) update(ctx context.Context, s *LocalStatusResponse) bool {
	if s == nil || s.KeepAwakeOnAC == nil || !*s.KeepAwakeOnAC || s.Power.OnBattery {
		i.release()
		return false
	}
	if i.lock != nil {
		return true
	}
	if time.Now().Before(i.retry) {
		return false
	}
	i.retry = time.Now().Add(time.Minute)
	bus, err := dbus.ConnectSystemBus()
	if err != nil {
		return false
	}
	defer bus.Close()
	timeout, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	manager := bus.Object("org.freedesktop.login1", "/org/freedesktop/login1")
	var fd dbus.UnixFD
	if err := manager.CallWithContext(timeout, "org.freedesktop.login1.Manager.Inhibit", 0, "idle", "Vorteo Node", "Keep the Node awake on AC power", "block").Store(&fd); err != nil {
		return false
	}
	syscall.CloseOnExec(int(fd))
	i.lock = os.NewFile(uintptr(fd), "Vorteo Node idle inhibitor")
	return i.lock != nil
}
