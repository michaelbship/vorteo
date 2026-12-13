package sched

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

// PressureUpdate is sent by an external high-priority service (such as oMLX or a thin
// inference gateway) to reserve RAM and signal latency pressure without coupling to vorteo-node.
type PressureUpdate struct {
	Source         string                 `json:"source"`
	Level          protocol.PressureLevel `json:"level"`
	ReservedMemMiB *int64                 `json:"reservedMemoryMiB,omitempty"`
	TTLSeconds     int                    `json:"ttlSeconds,omitempty"` // default 120s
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

// StartPressureHook exposes a local-only Unix socket (mode 0600) so external services
// (like oMLX on the Studio) can report RAM reservations, latency pressure, and GPU-second charges.
func (s *Scheduler) StartPressureHook(ctx context.Context, socketPath string) error {
	if socketPath == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(socketPath), 0700); err != nil {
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
		if req.Tenant == "" || req.DominantUnits < 0 {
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
