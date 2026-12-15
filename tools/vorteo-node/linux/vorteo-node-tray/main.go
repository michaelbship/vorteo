package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
)

var BuildVersion = "dev"

func acquireSingleInstanceLock(stateDir string) (*os.File, error) {
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		return nil, err
	}
	lockPath := filepath.Join(stateDir, "tray.lock")
	f, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = f.Close()
		return nil, fmt.Errorf("another vorteo-node-tray instance is already running")
	}
	return f, nil
}

func main() {
	var (
		stateDir            string
		showVersion         bool
		registerAutostart   bool
		unregisterAutostart bool
	)
	flag.StringVar(&stateDir, "state", DefaultStateDir(), "Vorteo Node state directory")
	flag.BoolVar(&showVersion, "version", false, "Print version and exit")
	flag.BoolVar(&registerAutostart, "register-autostart", false, "Write XDG autostart desktop entry and exit")
	flag.BoolVar(&unregisterAutostart, "unregister-autostart", false, "Remove XDG autostart desktop entry and exit")
	flag.Parse()

	if showVersion {
		fmt.Printf("vorteo-node-tray %s\n", BuildVersion)
		return
	}

	execPath, err := os.Executable()
	if err != nil {
		execPath = "vorteo-node-tray"
	}

	if registerAutostart {
		if err := SetTrayAutostart("", execPath, stateDir, true); err != nil {
			fmt.Fprintf(os.Stderr, "vorteo-node-tray: failed to register autostart: %v\n", err)
			os.Exit(1)
		}
		fmt.Println("Registered XDG autostart entry for vorteo-node-tray.")
		return
	}
	if unregisterAutostart {
		if err := SetTrayAutostart("", execPath, stateDir, false); err != nil {
			fmt.Fprintf(os.Stderr, "vorteo-node-tray: failed to remove autostart: %v\n", err)
			os.Exit(1)
		}
		fmt.Println("Removed XDG autostart entry for vorteo-node-tray.")
		return
	}

	if os.Getenv("DBUS_SESSION_BUS_ADDRESS") == "" && os.Getenv("DISPLAY") == "" && os.Getenv("WAYLAND_DISPLAY") == "" {
		fmt.Fprintln(os.Stderr, "vorteo-node-tray: no desktop session detected (headless Linux); exiting cleanly.")
		return
	}

	lockFile, err := acquireSingleInstanceLock(stateDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "vorteo-node-tray: %v\n", err)
		return
	}
	defer func() {
		_ = syscall.Flock(int(lockFile.Fd()), syscall.LOCK_UN)
		_ = lockFile.Close()
	}()

	app, err := NewTrayApp(stateDir, execPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "vorteo-node-tray: %v\n", err)
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	if err := app.Run(ctx); err != nil {
		fmt.Fprintf(os.Stderr, "vorteo-node-tray: %v\n", err)
		os.Exit(1)
	}
}
