// Package ledger implements a durable, zero-dependency, fsync-backed fair-share
// usage ledger with a 24-hour exponential half-life (U * 2^(-dt/24h)).
package ledger

import (
	"bufio"
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
)

const (
	// HalfLife is the decay window: yesterday's usage counts half.
	HalfLife = 24 * time.Hour

	compactThreshold = 256
)

// TenantRecord tracks exponentially decayed usage and cumulative resource totals.
type TenantRecord struct {
	Tenant        string  `json:"tenant"`
	DecayedUsage  float64 `json:"decayedUsage"`
	UpdatedAtNano int64   `json:"updatedAtNano"`
	CPUSecTotal   float64 `json:"cpuSecTotal"`
	GPUSecTotal   float64 `json:"gpuSecTotal"`
	MemGiBSec     float64 `json:"memGiBSec"`
}

type walEntry struct {
	Tenant      string  `json:"tenant"`
	DeltaUsage  float64 `json:"deltaUsage"`
	CPUSec      float64 `json:"cpuSec,omitempty"`
	GPUSec      float64 `json:"gpuSec,omitempty"`
	MemGiBSec   float64 `json:"memGiBSec,omitempty"`
	TimestampNs int64   `json:"ts"`
}

// Store maintains per-tenant fair-share usage with WAL durability and compaction.
type Store struct {
	dir        string
	mu         sync.Mutex
	records    map[string]*TenantRecord
	walFile    *os.File
	walEntries int
	now        func() time.Time
}

// Open loads checkpoint + replays WAL in dir.
func Open(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	s := &Store{
		dir:     dir,
		records: make(map[string]*TenantRecord),
		now:     time.Now,
	}
	ckptPath := filepath.Join(dir, "fairshare-checkpoint.json")
	var loaded []TenantRecord
	if err := identity.LoadJSON(ckptPath, &loaded); err == nil {
		for _, rec := range loaded {
			r := rec
			s.records[r.Tenant] = &r
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}

	walPath := filepath.Join(dir, "fairshare.wal.jsonl")
	if f, err := os.Open(walPath); err == nil {
		scanner := bufio.NewScanner(f)
		for scanner.Scan() {
			line := scanner.Bytes()
			if len(line) == 0 {
				continue
			}
			var e walEntry
			if json.Unmarshal(line, &e) == nil && e.Tenant != "" {
				s.applyLocked(e)
				s.walEntries++
			}
		}
		f.Close()
	}

	wf, err := os.OpenFile(walPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		return nil, err
	}
	s.walFile = wf
	return s, nil
}

// Close flushes and closes the WAL file.
func (s *Store) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.walFile == nil {
		return nil
	}
	_ = s.compactLocked()
	err := s.walFile.Close()
	s.walFile = nil
	return err
}

// SetClock overrides the clock for deterministic tests.
func (s *Store) SetClock(fn func() time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.now = fn
}

// Charge records a dominant-resource usage increment for tenant and persists it to WAL.
func (s *Store) Charge(tenant string, dominantUnits, cpuSec, gpuSec, memGiBSec float64) error {
	if tenant == "" || (dominantUnits <= 0 && cpuSec <= 0 && gpuSec <= 0 && memGiBSec <= 0) {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	entry := walEntry{
		Tenant:      tenant,
		DeltaUsage:  dominantUnits,
		CPUSec:      cpuSec,
		GPUSec:      gpuSec,
		MemGiBSec:   memGiBSec,
		TimestampNs: s.now().UnixNano(),
	}
	b, err := json.Marshal(entry)
	if err != nil {
		return err
	}
	if s.walFile != nil {
		if _, err := s.walFile.Write(append(b, '\n')); err != nil {
			return err
		}
		if err := s.walFile.Sync(); err != nil {
			return err
		}
	}
	s.applyLocked(entry)
	s.walEntries++
	if s.walEntries >= compactThreshold {
		_ = s.compactLocked()
	}
	return nil
}

// Usage returns the current exponentially decayed usage for tenant at now.
func (s *Store) Usage(tenant string) float64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.records[tenant]
	if !ok {
		return 0
	}
	return decay(rec.DecayedUsage, rec.UpdatedAtNano, s.now().UnixNano())
}

// Snapshot returns all tenants' decayed usage at now.
func (s *Store) Snapshot() map[string]TenantRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	nowNs := s.now().UnixNano()
	out := make(map[string]TenantRecord, len(s.records))
	for k, rec := range s.records {
		cp := *rec
		cp.DecayedUsage = decay(rec.DecayedUsage, rec.UpdatedAtNano, nowNs)
		cp.UpdatedAtNano = nowNs
		out[k] = cp
	}
	return out
}

func (s *Store) applyLocked(e walEntry) {
	rec, ok := s.records[e.Tenant]
	if !ok {
		rec = &TenantRecord{Tenant: e.Tenant, UpdatedAtNano: e.TimestampNs}
		s.records[e.Tenant] = rec
	}
	if e.TimestampNs > rec.UpdatedAtNano {
		rec.DecayedUsage = decay(rec.DecayedUsage, rec.UpdatedAtNano, e.TimestampNs)
		rec.UpdatedAtNano = e.TimestampNs
	}
	rec.DecayedUsage += e.DeltaUsage
	rec.CPUSecTotal += e.CPUSec
	rec.GPUSecTotal += e.GPUSec
	rec.MemGiBSec += e.MemGiBSec
}

func (s *Store) compactLocked() error {
	list := make([]TenantRecord, 0, len(s.records))
	for _, r := range s.records {
		list = append(list, *r)
	}
	if err := identity.SaveJSON(filepath.Join(s.dir, "fairshare-checkpoint.json"), list); err != nil {
		return err
	}
	if s.walFile != nil {
		_ = s.walFile.Close()
		walPath := filepath.Join(s.dir, "fairshare.wal.jsonl")
		f, err := os.OpenFile(walPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0600)
		if err != nil {
			return err
		}
		s.walFile = f
	}
	s.walEntries = 0
	return nil
}

func decay(usage float64, fromNs, toNs int64) float64 {
	if usage <= 0 || toNs <= fromNs {
		return usage
	}
	dt := time.Duration(toNs - fromNs)
	factor := math.Pow(2, -float64(dt)/float64(HalfLife))
	return usage * factor
}
