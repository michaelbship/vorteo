// Package ledger implements a durable, zero-dependency, fsync-backed fair-share
// usage ledger with a 24-hour exponential half-life (U * 2^(-dt/24h)).
package ledger

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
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

type checkpointFile struct {
	WALSeq  uint64         `json:"walSeq"`
	Records []TenantRecord `json:"records"`
}

type walEntry struct {
	Seq         uint64  `json:"seq,omitempty"`
	Tenant      string  `json:"tenant"`
	DeltaUsage  float64 `json:"deltaUsage"`
	CPUSec      float64 `json:"cpuSec,omitempty"`
	GPUSec      float64 `json:"gpuSec,omitempty"`
	MemGiBSec   float64 `json:"memGiBSec,omitempty"`
	TimestampNs int64   `json:"ts"`
}

// Store maintains per-tenant fair-share usage with WAL durability and compaction.
type Store struct {
	dir           string
	mu            sync.Mutex
	records       map[string]*TenantRecord
	walFile       *os.File
	walSeq        uint64
	checkpointSeq uint64
	walEntries    int
	now           func() time.Time
}

// Open loads checkpoint + replays WAL in dir, deduplicating by walSeq and truncating
// any incomplete trailing crash line.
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
	if raw, err := os.ReadFile(ckptPath); err == nil {
		trimmed := bytes.TrimSpace(raw)
		if len(trimmed) > 0 {
			if trimmed[0] == '[' {
				// Legacy array checkpoint format.
				var loaded []TenantRecord
				if err := json.Unmarshal(trimmed, &loaded); err != nil {
					return nil, err
				}
				for _, rec := range loaded {
					r := rec
					s.records[r.Tenant] = &r
				}
			} else {
				var ckpt checkpointFile
				if err := json.Unmarshal(trimmed, &ckpt); err != nil {
					return nil, err
				}
				s.checkpointSeq = ckpt.WALSeq
				s.walSeq = ckpt.WALSeq
				for _, rec := range ckpt.Records {
					r := rec
					s.records[r.Tenant] = &r
				}
			}
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}

	walPath := filepath.Join(dir, "fairshare.wal.jsonl")
	if f, err := os.Open(walPath); err == nil {
		var validBytes int64
		var fileSize int64
		if st, stErr := f.Stat(); stErr == nil {
			fileSize = st.Size()
		}
		br := bufio.NewReaderSize(f, 64*1024)
		needsTruncate := false
		for {
			line, readErr := br.ReadBytes('\n')
			if readErr != nil {
				if errors.Is(readErr, io.EOF) {
					if len(line) > 0 {
						// Incomplete trailing line without terminating newline (crash mid-write).
						needsTruncate = true
					}
					break
				}
				f.Close()
				return nil, readErr
			}
			trimmed := bytes.TrimSpace(line)
			if len(trimmed) == 0 {
				validBytes += int64(len(line))
				continue
			}
			var e walEntry
			if err := json.Unmarshal(trimmed, &e); err != nil || e.Tenant == "" {
				// Truncate from the first corrupt/partial trailing crash record.
				needsTruncate = true
				break
			}
			validBytes += int64(len(line))
			if e.Seq > 0 && e.Seq <= s.checkpointSeq {
				continue
			}
			if e.Seq > s.walSeq {
				s.walSeq = e.Seq
			}
			s.applyLocked(e)
			s.walEntries++
		}
		f.Close()
		if needsTruncate && validBytes < fileSize {
			if err := os.Truncate(walPath, validBytes); err != nil {
				return nil, err
			}
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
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

func validChargeNum(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0) && v >= 0
}

// Charge records a dominant-resource usage increment for tenant and persists it to WAL.
func (s *Store) Charge(tenant string, dominantUnits, cpuSec, gpuSec, memGiBSec float64) error {
	if !validChargeNum(dominantUnits) || !validChargeNum(cpuSec) || !validChargeNum(gpuSec) || !validChargeNum(memGiBSec) {
		return errors.New("invalid non-finite or negative charge value")
	}
	if tenant == "" || (dominantUnits <= 0 && cpuSec <= 0 && gpuSec <= 0 && memGiBSec <= 0) {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	nextSeq := s.walSeq + 1
	entry := walEntry{
		Seq:         nextSeq,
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
	s.walSeq = nextSeq
	s.applyLocked(entry)
	s.walEntries++
	if s.walEntries >= compactThreshold {
		_ = s.compactLocked()
	}
	return nil
}

// Compact forces a checkpoint + atomic WAL rotation (also useful for tests).
func (s *Store) Compact() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.compactLocked()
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
	ckpt := checkpointFile{
		WALSeq:  s.walSeq,
		Records: list,
	}
	if err := identity.SaveJSON(filepath.Join(s.dir, "fairshare-checkpoint.json"), ckpt); err != nil {
		return err
	}
	s.checkpointSeq = s.walSeq
	if s.walFile != nil {
		walPath := filepath.Join(s.dir, "fairshare.wal.jsonl")
		tmpWal := walPath + ".new"
		newFile, err := os.OpenFile(tmpWal, os.O_CREATE|os.O_WRONLY|os.O_TRUNC|os.O_APPEND, 0600)
		if err != nil {
			return err
		}
		if err := newFile.Sync(); err != nil {
			newFile.Close()
			_ = os.Remove(tmpWal)
			return err
		}
		if err := os.Rename(tmpWal, walPath); err != nil {
			newFile.Close()
			_ = os.Remove(tmpWal)
			return err
		}
		oldFile := s.walFile
		s.walFile = newFile
		_ = oldFile.Close()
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
