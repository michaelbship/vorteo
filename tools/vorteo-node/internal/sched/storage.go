package sched

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/audit"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/profile"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/sys"
)

// ErrStorageQuotaExceeded is returned when a machine OS free-disk floor or
// per-tenant soft storage quota refuses a new job, write, or upload.
var ErrStorageQuotaExceeded = errors.New("storage quota exceeded")

const (
	defaultUsageCacheTTL  = 60 * time.Second
	maxWalkEntriesPerRoot = 250000
)

type tenantUsageEntry struct {
	usedBytes  int64
	deltaBytes int64
	scannedAt  time.Time
	scanning   bool
}

// StorageGuard enforces Tier 1 daemon-level storage guardrails:
//   - Machine-wide OS free-disk floor (Config.MinFreeDiskBytes, Config.MaxDiskPercent)
//   - Per-tenant soft storage quotas (PeerGrant.MaxStorageBytes)
type StorageGuard struct {
	store    *identity.Store
	auditLog *audit.Logger
	diskPath string
	now      func() time.Time
	freeFn   func(string) (int64, error)
	totalFn  func(string) (int64, error)

	mu    sync.Mutex
	cache map[string]*tenantUsageEntry
}

// NewStorageGuard constructs a StorageGuard bound to store and auditLog.
func NewStorageGuard(diskPath string, store *identity.Store, aud *audit.Logger) *StorageGuard {
	return &StorageGuard{
		store:    store,
		auditLog: aud,
		diskPath: diskPath,
		now:      time.Now,
		freeFn:   sys.FreeDiskBytes,
		totalFn:  sys.TotalDiskBytes,
		cache:    make(map[string]*tenantUsageEntry),
	}
}

// freeFloorBytes returns the free space jobs must leave on the filesystem hosting
// path: the larger of the absolute floor (Config.MinFreeDiskBytes) and the space
// kept clear by the disk fullness cap (Config.MaxDiskPercent). 0 means no floor.
func (g *StorageGuard) freeFloorBytes(path string) int64 {
	cfg := g.store.Config()
	floor := cfg.MinFreeDiskBytes
	if pct := identity.EffectiveCapPercent(cfg.MaxDiskPercent); pct < 100 && g.totalFn != nil {
		if total, err := g.totalFn(path); err == nil && total > 0 {
			floor = max(floor, total/100*int64(100-pct))
		}
	}
	return floor
}

// DiskCapBytes reports the state directory filesystem's size and the free space
// the configured floors keep clear, for status estimates.
func (g *StorageGuard) DiskCapBytes() (totalBytes, floorBytes int64) {
	if g == nil {
		return 0, 0
	}
	if g.totalFn != nil {
		totalBytes, _ = g.totalFn(g.diskPath)
	}
	return totalBytes, g.freeFloorBytes(g.diskPath)
}

// CheckAdmission verifies both the machine-wide OS free-disk floor and the
// caller's per-tenant soft storage quota before admitting a job, write, or push.
func (g *StorageGuard) CheckAdmission(access profile.AccessContext, incomingBytes int64, action string) error {
	if g == nil {
		return nil
	}
	if incomingBytes < 0 {
		incomingBytes = 0
	}

	// 1. Machine-wide OS free-disk safety floor.
	probePath := g.diskPath
	if access.DefaultRoot != "" {
		if _, err := os.Stat(access.DefaultRoot); err == nil {
			probePath = access.DefaultRoot
		}
	}
	if minFree := g.freeFloorBytes(probePath); minFree > 0 {
		if freeBytes, err := g.freeFn(probePath); err == nil {
			if freeBytes-incomingBytes < minFree {
				reason := fmt.Sprintf("free disk %s minus incoming %s is below OS safety floor %s",
					formatBytes(freeBytes), formatBytes(incomingBytes), formatBytes(minFree))
				g.recordAudit("storage.disk_floor_breached", access, action, reason, incomingBytes)
				return fmt.Errorf("%w: %s", ErrStorageQuotaExceeded, reason)
			}
		}
	}

	// 2. Per-tenant soft storage quota.
	quota := access.Peer.MaxStorageBytes
	if quota > 0 {
		used := g.TenantUsageBytes(access)
		if used+incomingBytes > quota {
			reason := fmt.Sprintf("tenant %q storage usage %s + %s exceeds quota %s",
				access.Peer.Tenant, formatBytes(used), formatBytes(incomingBytes), formatBytes(quota))
			g.recordAudit("storage.quota_exceeded", access, action, reason, incomingBytes)
			return fmt.Errorf("%w: %s", ErrStorageQuotaExceeded, reason)
		}
	}
	return nil
}

// FreeDiskFloorBreached reports whether the host's current free disk has dropped
// below the configured floor (Config.MinFreeDiskBytes or Config.MaxDiskPercent).
func (g *StorageGuard) FreeDiskFloorBreached() (breached bool, freeBytes int64, floorBytes int64) {
	if g == nil {
		return false, 0, 0
	}
	floorBytes = g.freeFloorBytes(g.diskPath)
	if floorBytes <= 0 {
		return false, 0, 0
	}
	free, err := g.freeFn(g.diskPath)
	if err != nil {
		return false, 0, floorBytes
	}
	return free < floorBytes, free, floorBytes
}

// RecordWrite immediately adjusts a tenant's cached usage delta after a
// mutating fs write or completed transfer push so bursts are tracked between
// 60-second background rescans.
func (g *StorageGuard) RecordWrite(tenant string, deltaBytes int64) {
	if g == nil || tenant == "" || deltaBytes == 0 {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	ent, ok := g.cache[tenant]
	if !ok {
		return
	}
	ent.deltaBytes += deltaBytes
	if ent.usedBytes+ent.deltaBytes < 0 {
		ent.deltaBytes = -ent.usedBytes
	}
}

// UsageFor returns (usedBytes, quotaBytes) for status reporting. When quotaBytes == 0
// and no cached scan exists yet, usedBytes is 0 to keep /v1/status instantaneous.
func (g *StorageGuard) UsageFor(access profile.AccessContext) (usedBytes, quotaBytes int64) {
	if g == nil {
		return 0, 0
	}
	quotaBytes = access.Peer.MaxStorageBytes
	if quotaBytes <= 0 {
		g.mu.Lock()
		if ent, ok := g.cache[access.Peer.Tenant]; ok {
			usedBytes = max(int64(0), ent.usedBytes+ent.deltaBytes)
		}
		g.mu.Unlock()
		return usedBytes, 0
	}
	return g.TenantUsageBytes(access), quotaBytes
}

// TenantUsageBytes returns the cached byte footprint across a tenant's granted
// roots (or DefaultRoot when full-user has no explicit roots). The first call
// scans synchronously; subsequent stale reads trigger a non-blocking refresh.
func (g *StorageGuard) TenantUsageBytes(access profile.AccessContext) int64 {
	if g == nil {
		return 0
	}
	tenant := access.Peer.Tenant
	roots := g.rootsFor(access)
	if len(roots) == 0 {
		return 0
	}
	now := g.now()

	g.mu.Lock()
	ent, exists := g.cache[tenant]
	if exists {
		total := max(int64(0), ent.usedBytes+ent.deltaBytes)
		stale := now.Sub(ent.scannedAt) >= defaultUsageCacheTTL
		if stale && !ent.scanning {
			ent.scanning = true
			rootsCopy := append([]string(nil), roots...)
			go g.rescanAsync(tenant, rootsCopy)
		}
		g.mu.Unlock()
		return total
	}
	ent = &tenantUsageEntry{scanning: true}
	g.cache[tenant] = ent
	g.mu.Unlock()

	used := scanRootsBytes(roots)
	g.mu.Lock()
	ent.usedBytes = used
	ent.deltaBytes = 0
	ent.scannedAt = g.now()
	ent.scanning = false
	g.mu.Unlock()
	return used
}

func (g *StorageGuard) rescanAsync(tenant string, roots []string) {
	used := scanRootsBytes(roots)
	g.mu.Lock()
	if ent, ok := g.cache[tenant]; ok {
		ent.usedBytes = used
		ent.deltaBytes = 0
		ent.scannedAt = g.now()
		ent.scanning = false
	}
	g.mu.Unlock()
}

func (g *StorageGuard) rootsFor(access profile.AccessContext) []string {
	if len(access.AllowedRoots) > 0 {
		return access.AllowedRoots
	}
	if access.DefaultRoot != "" {
		return []string{access.DefaultRoot}
	}
	return nil
}

func (g *StorageGuard) recordAudit(auditAction string, access profile.AccessContext, op, reason string, incoming int64) {
	if g.auditLog == nil {
		return
	}
	_, _ = g.auditLog.Append(audit.Event{
		Action:   auditAction,
		Decision: "denied",
		Reason:   reason,
		HostID:   access.Peer.HostID,
		Tenant:   access.Peer.Tenant,
		Bytes:    incoming,
		Metadata: map[string]string{
			"operation": op,
		},
	})
}

func scanRootsBytes(roots []string) int64 {
	var total int64
	seen := make(map[string]struct{}, len(roots))
	for _, root := range roots {
		clean := filepath.Clean(root)
		if _, dup := seen[clean]; dup {
			continue
		}
		seen[clean] = struct{}{}
		count := 0
		_ = filepath.WalkDir(clean, func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			count++
			if count > maxWalkEntriesPerRoot {
				return filepath.SkipAll
			}
			// Never follow symlinks when accounting storage.
			if d.Type()&os.ModeSymlink != 0 {
				return nil
			}
			if d.IsDir() {
				return nil
			}
			if info, statErr := d.Info(); statErr == nil {
				total += info.Size()
			}
			return nil
		})
	}
	return total
}

// ParseByteSize parses human-readable byte sizes such as "500M", "20G", "100GiB",
// "1T", or plain integer byte counts. Empty or "0" returns 0.
func ParseByteSize(raw string) (int64, error) {
	s := strings.TrimSpace(raw)
	if s == "" || s == "0" {
		return 0, nil
	}
	upper := strings.ToUpper(s)
	type suffixMult struct {
		suffix string
		mult   int64
	}
	suffixes := []suffixMult{
		{"TIB", 1 << 40},
		{"TB", 1 << 40},
		{"T", 1 << 40},
		{"GIB", 1 << 30},
		{"GB", 1 << 30},
		{"G", 1 << 30},
		{"MIB", 1 << 20},
		{"MB", 1 << 20},
		{"M", 1 << 20},
		{"KIB", 1 << 10},
		{"KB", 1 << 10},
		{"K", 1 << 10},
		{"B", 1},
	}
	mult := int64(1)
	numPart := upper
	for _, sm := range suffixes {
		if strings.HasSuffix(upper, sm.suffix) {
			numPart = strings.TrimSpace(strings.TrimSuffix(upper, sm.suffix))
			mult = sm.mult
			break
		}
	}
	v, err := strconv.ParseInt(numPart, 10, 64)
	if err != nil || v < 0 {
		return 0, fmt.Errorf("invalid byte size %q", raw)
	}
	if mult > 1 && v > (1<<62)/mult {
		return 0, fmt.Errorf("byte size %q overflows int64", raw)
	}
	return v * mult, nil
}

func formatBytes(b int64) string {
	switch {
	case b >= 1<<30:
		return fmt.Sprintf("%.2f GiB", float64(b)/float64(1<<30))
	case b >= 1<<20:
		return fmt.Sprintf("%.1f MiB", float64(b)/float64(1<<20))
	case b >= 1<<10:
		return fmt.Sprintf("%.1f KiB", float64(b)/float64(1<<10))
	default:
		return fmt.Sprintf("%d B", b)
	}
}
