package sched

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

const (
	// MaxPressureTTLSeconds caps how long a single external pressure reservation can last.
	MaxPressureTTLSeconds = 600
	// MaxSingleChargeUnits caps a single external charge request to prevent overflow/DoS.
	MaxSingleChargeUnits = 1e9
	// DarwinMaxUnixSocketPath is the macOS sockaddr_un.sun_path hard byte limit (including NUL).
	DarwinMaxUnixSocketPath = 104
)

// PressureUpdate is sent by an external high-priority service (such as oMLX or a thin
// inference gateway) to reserve RAM and signal latency pressure without coupling to vorteo-node.
type PressureUpdate struct {
	Source         string                 `json:"source"`
	Level          protocol.PressureLevel `json:"level"`
	ReservedMemMiB *int64                 `json:"reservedMemoryMiB,omitempty"`
	TTLSeconds     int                    `json:"ttlSeconds,omitempty"` // default 120s, clamped <= 600s
}

// ExternalCharge bills external resource consumption (e.g. oMLX GPU-seconds) into the
// shared 24h half-life DRF ledger so heavy inference users share fairly with compute builds.
type ExternalCharge struct {
	Source        string  `json:"source"`
	Tenant        string  `json:"tenant"`
	DominantUnits float64 `json:"dominantUnits"`
	GPUSec        float64 `json:"gpuSec,omitempty"`
	CPUSec        float64 `json:"cpuSec,omitempty"`
	MemGiBSec     float64 `json:"memGiBSec,omitempty"`
}

func validateChargeValue(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0) && v >= 0 && v <= MaxSingleChargeUnits
}

// StartPressureHook exposes a local-only Unix socket (mode 0600) so external services
// (like oMLX on the Studio) can report RAM reservations, latency pressure, and GPU-second charges.
func (s *Scheduler) StartPressureHook(ctx context.Context, socketPath string) error {
	if socketPath == "" {
		return nil
	}
	if runtime.GOOS == "darwin" && len(socketPath) >= DarwinMaxUnixSocketPath {
		return fmt.Errorf("pressure socket path %q (%d bytes) exceeds macOS %d-byte Unix socket limit", socketPath, len(socketPath), DarwinMaxUnixSocketPath)
	}
	parentDir := filepath.Dir(socketPath)
	if err := os.MkdirAll(parentDir, 0700); err != nil {
		return err
	}
	_ = os.Remove(socketPath)
	ln, err := net.Listen("unix", socketPath)
	if err != nil {
		return err
	}
	if err := os.Chmod(socketPath, 0600); err != nil {
		ln.Close()
		return err
	}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/pressure", func(w http.ResponseWriter, r *http.Request) {
		var req PressureUpdate
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&req); err != nil {
			http.Error(w, "invalid json", http.StatusBadRequest)
			return
		}
		if err := s.ApplyPressure(req); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(s.PressureStatus())
	})
	mux.HandleFunc("POST /v1/charge", func(w http.ResponseWriter, r *http.Request) {
		var req ExternalCharge
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&req); err != nil {
			http.Error(w, "invalid json", http.StatusBadRequest)
			return
		}
		if req.Tenant == "" ||
			!validateChargeValue(req.DominantUnits) ||
			!validateChargeValue(req.CPUSec) ||
			!validateChargeValue(req.GPUSec) ||
			!validateChargeValue(req.MemGiBSec) {
			http.Error(w, "invalid charge", http.StatusBadRequest)
			return
		}
		if err := s.ledger.Charge(req.Tenant, req.DominantUnits, req.CPUSec, req.GPUSec, req.MemGiBSec); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("GET /v1/status", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(s.PressureStatus())
	})

	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() {
		<-ctx.Done()
		shutCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutCtx)
		_ = os.Remove(socketPath)
	}()
	go func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			// Logged by caller if needed.
		}
	}()
	return nil
}
