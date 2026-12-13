// Package sched implements the multi-tenant Dominant Resource Fairness (DRF)
// scheduler, memory admission, 5-second process-tree resource accounting,
// priority pricing (2x/1x/0.5x), and the 4-rung throttling/pause ladder.
package sched

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/audit"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/ledger"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/profile"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/sys"
)

const (
	defaultJobMemMiB      int64 = 512
	defaultSamplePeriod         = 5 * time.Second
	calmStepDownInterval        = 1 * time.Minute
	maxWaitSeconds              = 50
	defaultMaxJobLogBytes int64 = 64 << 20 // 64 MiB per-job log cap
	safeDefaultPath             = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
)

type jobEntry struct {
	mu             sync.Mutex
	snap           protocol.JobSnapshot
	req            protocol.ExecStartRequest
	access         profile.AccessContext
	osUser         *sys.OSUserInfo
	logPath        string
	pgid           int
	cmd            *exec.Cmd
	lastCPUSec     float64
	lastSampleTime time.Time
	doneOnce       sync.Once
	doneCh         chan struct{}
	updateCh       chan struct{}
}

func (j *jobEntry) closeDone() {
	j.doneOnce.Do(func() {
		close(j.doneCh)
	})
}

type efficiencyOp struct {
	pgid       int
	background bool
}

func applyEfficiencyOps(ops []efficiencyOp) {
	for _, op := range ops {
		_ = sys.ApplyEfficiencyMode(op.pgid, op.background)
	}
}

type cappedLogWriter struct {
	mu        sync.Mutex
	f         *os.File
	written   int64
	limit     int64
	truncated bool
}

func (w *cappedLogWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.limit <= 0 {
		return w.f.Write(p)
	}
	if w.written >= w.limit {
		return len(p), nil
	}
	rem := w.limit - w.written
	if int64(len(p)) <= rem {
		n, err := w.f.Write(p)
		w.written += int64(n)
		return n, err
	}
	if rem > 0 {
		n, err := w.f.Write(p[:rem])
		w.written += int64(n)
		if err != nil {
			return n, err
		}
	}
	if !w.truncated {
		w.truncated = true
		_, _ = w.f.Write([]byte("\n[vorteo-node: log output truncated at size limit]\n"))
	}
	return len(p), nil
}

// PressureState summarizes the scheduler's current external pressure and ladder rung.
type PressureState struct {
	Level           protocol.PressureLevel `json:"level"`
	LadderRung      int                    `json:"ladderRung"`
	ReservedMemMiB  int64                  `json:"reservedMemoryMiB"`
	AvailableMemMiB int64                  `json:"availableMemoryMiB"`
	TotalBuildMiB   int64                  `json:"totalBuildMemoryMiB"`
	ActiveJobs      int                    `json:"activeJobs"`
	QueuedJobs      int                    `json:"queuedJobs"`
	Draining        bool                   `json:"draining"`
}

// Scheduler owns job admission, DRF fair-share ordering, throttling, and process tracking.
type Scheduler struct {
	jobsDir     string
	store       *identity.Store
	ledger      *ledger.Store
	auditLog    *audit.Logger
	sampleTick  time.Duration
	maxLogBytes int64

	mu              sync.Mutex
	jobs            map[string]*jobEntry
	idempotency     map[string]string        // tenant+key -> jobID
	inFlightIdem    map[string]chan struct{} // tenant+key currently being submitted
	queue           []*jobEntry
	running         []*jobEntry
	totalMemMiB     int64
	reservedOSMiB   int64
	extReservedMiB  int64
	pressureLevel   protocol.PressureLevel
	pressureExpires time.Time
	ladderRung      int
	lastCalmAt      time.Time
	draining        bool
	stopCh          chan struct{}
	now             func() time.Time
}

// New constructs a Scheduler backed by store, fair-share ledger, and audit logger.
func New(jobsDir string, store *identity.Store, led *ledger.Store, aud *audit.Logger) (*Scheduler, error) {
	if err := os.MkdirAll(jobsDir, 0700); err != nil {
		return nil, err
	}
	cfg := store.Config()
	tel := sys.CollectTelemetry(jobsDir)
	totalMem := cfg.MaxMemoryMiB
	if totalMem <= 0 {
		totalMem = tel.TotalMemoryMiB
	}
	if totalMem <= 0 {
		totalMem = 8192
	}
	reservedOS := cfg.ReservedOSMiB
	if reservedOS <= 0 {
		reservedOS = min(16384, totalMem/8)
	}
	return &Scheduler{
		jobsDir:       jobsDir,
		store:         store,
		ledger:        led,
		auditLog:      aud,
		sampleTick:    defaultSamplePeriod,
		maxLogBytes:   defaultMaxJobLogBytes,
		jobs:          make(map[string]*jobEntry),
		idempotency:   make(map[string]string),
		inFlightIdem:  make(map[string]chan struct{}),
		totalMemMiB:   totalMem,
		reservedOSMiB: reservedOS,
		pressureLevel: protocol.PressureGreen,
		lastCalmAt:    time.Now(),
		stopCh:        make(chan struct{}),
		now:           time.Now,
	}, nil
}

// Start launches the background 5-second resource sampler and ladder step-down loop.
func (s *Scheduler) Start(ctx context.Context) {
	go func() {
		ticker := time.NewTicker(s.sampleTick)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-s.stopCh:
				return
			case <-ticker.C:
				s.sampleAndMaintain()
			}
		}
	}()
}

// Stop stops background monitoring loops.
func (s *Scheduler) Stop() {
	select {
	case <-s.stopCh:
	default:
		close(s.stopCh)
	}
}

// SetDraining pauses admitting new queued jobs while allowing active jobs to finish.
func (s *Scheduler) SetDraining(drain bool) {
	s.mu.Lock()
	s.draining = drain
	s.mu.Unlock()
	if !drain {
		s.dispatch()
	}
}

// ActiveCount returns the number of currently running or paused jobs.
func (s *Scheduler) ActiveCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.running)
}

// ApplyPressure processes an external pressure/reservation update (e.g. from oMLX).
func (s *Scheduler) ApplyPressure(u PressureUpdate) error {
	switch u.Level {
	case "", protocol.PressureGreen, protocol.PressureDegraded, protocol.PressureCritical:
	default:
		return fmt.Errorf("invalid pressure level %q", u.Level)
	}
	if u.ReservedMemMiB != nil && *u.ReservedMemMiB < 0 {
		return errors.New("reservedMemoryMiB must be non-negative")
	}
	s.mu.Lock()
	if u.ReservedMemMiB != nil {
		s.extReservedMiB = *u.ReservedMemMiB
	}
	ttlSec := u.TTLSeconds
	if ttlSec <= 0 {
		ttlSec = 120
	}
	if ttlSec > MaxPressureTTLSeconds {
		ttlSec = MaxPressureTTLSeconds
	}
	ttl := time.Duration(ttlSec) * time.Second
	if u.Level != "" {
		s.pressureLevel = u.Level
		s.pressureExpires = s.now().Add(ttl)
		switch u.Level {
		case protocol.PressureDegraded:
			if s.ladderRung < 1 {
				s.ladderRung = 1
			} else if s.ladderRung < 2 {
				s.ladderRung = 2
			}
		case protocol.PressureCritical:
			s.ladderRung = 3
		case protocol.PressureGreen:
			s.lastCalmAt = s.now()
		}
	}
	effOps := s.applyLadderLocked()
	s.mu.Unlock()
	applyEfficiencyOps(effOps)
	return nil
}

// PressureStatus returns current reservation, pressure level, ladder rung, and queue depth.
func (s *Scheduler) PressureStatus() PressureState {
	s.mu.Lock()
	defer s.mu.Unlock()
	return PressureState{
		Level:           s.pressureLevel,
		LadderRung:      s.ladderRung,
		ReservedMemMiB:  s.reservedOSMiB + s.extReservedMiB,
		AvailableMemMiB: s.freeBuildMemLocked(),
		TotalBuildMiB:   s.buildPoolMemLocked(),
		ActiveJobs:      len(s.running),
		QueuedJobs:      len(s.queue),
		Draining:        s.draining,
	}
}

// FairShareFor returns a tenant's live DRF fair-share standing.
func (s *Scheduler) FairShareFor(tenant string) protocol.FairShareView {
	s.mu.Lock()
	share := s.tenantShareLocked(tenant)
	runningCopy := append([]*jobEntry(nil), s.running...)
	queueCopy := append([]*jobEntry(nil), s.queue...)
	s.mu.Unlock()

	view := protocol.FairShareView{
		Tenant:        tenant,
		ShareFraction: share,
		DecayedUsage:  s.ledger.Usage(tenant),
	}
	for _, j := range runningCopy {
		j.mu.Lock()
		match := j.snap.Tenant == tenant
		borrowed := j.snap.Borrowed
		paused := j.snap.State == protocol.JobPaused
		j.mu.Unlock()
		if !match {
			continue
		}
		view.ActiveJobs++
		if borrowed {
			view.BorrowedJobs++
		}
		if paused {
			view.PausedJobs++
		}
	}
	for _, j := range queueCopy {
		j.mu.Lock()
		match := j.snap.Tenant == tenant
		j.mu.Unlock()
		if match {
			view.QueuedJobs++
		}
	}
	return view
}

// Submit validates, audits, enqueues, and dispatches a managed job.
func (s *Scheduler) Submit(access profile.AccessContext, req protocol.ExecStartRequest) (protocol.JobSnapshot, error) {
	if err := access.RequireCapability(protocol.CapExec); err != nil {
		if s.auditLog != nil {
			_, _ = s.auditLog.Append(audit.Event{
				Action:         "exec.submit",
				Decision:       "denied",
				Reason:         err.Error(),
				HostID:         access.Peer.HostID,
				Tenant:         access.Peer.Tenant,
				WorkspaceID:    req.Attribution.WorkspaceID,
				AgentID:        req.Attribution.AgentID,
				ThreadID:       req.Attribution.ThreadID,
				RequestID:      req.Attribution.RequestID,
				Path:           req.Cwd,
				CommandSummary: req.Command,
			})
		}
		return protocol.JobSnapshot{}, err
	}
	if strings.TrimSpace(req.Command) == "" && len(req.Argv) == 0 {
		return protocol.JobSnapshot{}, errors.New("command or argv is required")
	}
	if req.Priority == "" {
		req.Priority = protocol.PriorityNormal
	}
	if !req.Priority.Valid() {
		return protocol.JobSnapshot{}, fmt.Errorf("invalid priority %q", req.Priority)
	}
	cwd, err := access.ResolvePath(req.Cwd)
	if err != nil {
		return protocol.JobSnapshot{}, err
	}
	req.Cwd = cwd
	if req.MemoryMiB <= 0 {
		req.MemoryMiB = defaultJobMemMiB
	}
	for k, v := range req.Env {
		if k == "" || strings.ContainsRune(k, '=') || strings.ContainsRune(k, 0) || strings.ContainsRune(v, 0) {
			return protocol.JobSnapshot{}, errors.New("invalid environment variable key or value")
		}
	}

	var osUser *sys.OSUserInfo
	if access.OSUser != "" {
		u, err := sys.LookupOSUser(access.OSUser)
		if err != nil {
			return protocol.JobSnapshot{}, fmt.Errorf("osUser %q lookup failed: %w", access.OSUser, err)
		}
		osUser = &u
	}

	tenant := access.Peer.Tenant
	idemKey := ""
	if req.IdempotencyKey != "" {
		idemKey = tenant + ":" + req.IdempotencyKey
	}

	var inFlightCh chan struct{}
	for {
		s.mu.Lock()
		if idemKey != "" {
			if existingID, ok := s.idempotency[idemKey]; ok {
				if existing, ok := s.jobs[existingID]; ok {
					existing.mu.Lock()
					snap := existing.snap
					existing.mu.Unlock()
					s.mu.Unlock()
					return snap, nil
				}
			}
			if waitCh, pending := s.inFlightIdem[idemKey]; pending {
				s.mu.Unlock()
				<-waitCh
				continue
			}
		}
		if s.draining {
			s.mu.Unlock()
			return protocol.JobSnapshot{}, errors.New("node is draining for maintenance or update")
		}
		poolMem := s.buildPoolMemLocked()
		if req.MemoryMiB > poolMem && poolMem > 0 {
			s.mu.Unlock()
			return protocol.JobSnapshot{}, fmt.Errorf("requested memory %d MiB exceeds node compute pool %d MiB", req.MemoryMiB, poolMem)
		}
		if idemKey != "" {
			inFlightCh = make(chan struct{})
			s.inFlightIdem[idemKey] = inFlightCh
		}
		s.mu.Unlock()
		break
	}
	if inFlightCh != nil {
		defer func() {
			s.mu.Lock()
			if cur, ok := s.inFlightIdem[idemKey]; ok && cur == inFlightCh {
				delete(s.inFlightIdem, idemKey)
				close(inFlightCh)
			}
			s.mu.Unlock()
		}()
	}

	jobID, err := identity.RandomHex(8)
	if err != nil {
		return protocol.JobSnapshot{}, err
	}
	jobID = "job_" + jobID

	// Record audit intent BEFORE admitting the job (fail-closed in strict mode).
	cmdSummary := req.Command
	if cmdSummary == "" {
		cmdSummary = strings.Join(req.Argv, " ")
	}
	if len(cmdSummary) > 240 {
		cmdSummary = cmdSummary[:240] + "..."
	}
	cmdHash := sha256.Sum256([]byte(cmdSummary))
	if _, err := s.auditLog.Append(audit.Event{
		Action:         "exec.submit",
		Decision:       "allowed",
		HostID:         access.Peer.HostID,
		Tenant:         tenant,
		WorkspaceID:    req.Attribution.WorkspaceID,
		AgentID:        req.Attribution.AgentID,
		ThreadID:       req.Attribution.ThreadID,
		RequestID:      req.Attribution.RequestID,
		JobID:          jobID,
		Path:           cwd,
		ExecutableHash: hex.EncodeToString(cmdHash[:]),
		CommandSummary: cmdSummary,
		Metadata: map[string]string{
			"priority": string(req.Priority),
			"memMiB":   fmt.Sprintf("%d", req.MemoryMiB),
		},
	}); err != nil {
		return protocol.JobSnapshot{}, fmt.Errorf("audit refused exec submission: %w", err)
	}

	logPath := filepath.Join(s.jobsDir, jobID+".log")
	if err := os.WriteFile(logPath, nil, 0600); err != nil {
		return protocol.JobSnapshot{}, err
	}

	entry := &jobEntry{
		snap: protocol.JobSnapshot{
			JobID:          jobID,
			IdempotencyKey: req.IdempotencyKey,
			Tenant:         tenant,
			HostID:         access.Peer.HostID,
			Cwd:            cwd,
			State:          protocol.JobQueued,
			Priority:       req.Priority,
			MemoryMiB:      req.MemoryMiB,
			CreatedAt:      s.now().Unix(),
		},
		req:      req,
		access:   access,
		osUser:   osUser,
		logPath:  logPath,
		doneCh:   make(chan struct{}),
		updateCh: make(chan struct{}, 1),
	}

	s.mu.Lock()
	s.jobs[jobID] = entry
	if idemKey != "" {
		s.idempotency[idemKey] = jobID
		if cur, ok := s.inFlightIdem[idemKey]; ok && cur == inFlightCh {
			delete(s.inFlightIdem, idemKey)
			close(inFlightCh)
		}
	}
	s.queue = append(s.queue, entry)
	s.mu.Unlock()

	s.dispatch()

	entry.mu.Lock()
	snap := entry.snap
	entry.mu.Unlock()
	return snap, nil
}

// Get returns the current snapshot of jobID, enforcing tenant ownership.
func (s *Scheduler) Get(tenant, jobID string) (protocol.JobSnapshot, error) {
	entry, err := s.lookupForTenant(tenant, jobID)
	if err != nil {
		return protocol.JobSnapshot{}, err
	}
	entry.mu.Lock()
	defer entry.mu.Unlock()
	return entry.snap, nil
}

// List returns all jobs owned by tenant, newest first.
func (s *Scheduler) List(tenant string) []protocol.JobSnapshot {
	s.mu.Lock()
	entries := make([]*jobEntry, 0, len(s.jobs))
	for _, j := range s.jobs {
		if tenant == "" || j.snap.Tenant == tenant {
			entries = append(entries, j)
		}
	}
	s.mu.Unlock()
	out := make([]protocol.JobSnapshot, 0, len(entries))
	for _, j := range entries {
		j.mu.Lock()
		out = append(out, j.snap)
		j.mu.Unlock()
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt > out[j].CreatedAt })
	return out
}

// Wait blocks up to req.TimeoutSec (clamped <= 50s) for completion or new log output.
func (s *Scheduler) Wait(ctx context.Context, tenant string, req protocol.ExecWaitRequest) (protocol.ExecWaitResponse, error) {
	entry, err := s.lookupForTenant(tenant, req.JobID)
	if err != nil {
		return protocol.ExecWaitResponse{}, err
	}
	timeout := req.TimeoutSec
	if timeout <= 0 {
		timeout = 30
	}
	if timeout > maxWaitSeconds {
		timeout = maxWaitSeconds
	}
	maxBytes := req.MaxBytes
	if maxBytes <= 0 || maxBytes > 256*1024 {
		maxBytes = 64 * 1024
	}

	readLogs := func() (protocol.ExecWaitResponse, bool) {
		entry.mu.Lock()
		snap := entry.snap
		logPath := entry.logPath
		entry.mu.Unlock()

		chunk, nextOff, truncated := readLogSlice(logPath, req.LogOffset, maxBytes)
		snap.LogBytes = max(snap.LogBytes, nextOff)
		terminal := snap.State == protocol.JobSucceeded || snap.State == protocol.JobFailed || snap.State == protocol.JobCancelled
		return protocol.ExecWaitResponse{
			Job:           snap,
			LogChunk:      chunk,
			NextLogOffset: nextOff,
			Truncated:     truncated,
		}, terminal || len(chunk) > 0
	}

	if resp, ready := readLogs(); ready {
		return resp, nil
	}

	timer := time.NewTimer(time.Duration(timeout) * time.Second)
	defer timer.Stop()
	poll := time.NewTicker(250 * time.Millisecond)
	defer poll.Stop()

	for {
		select {
		case <-ctx.Done():
			resp, _ := readLogs()
			return resp, ctx.Err()
		case <-entry.doneCh:
			resp, _ := readLogs()
			return resp, nil
		case <-timer.C:
			resp, _ := readLogs()
			return resp, nil
		case <-poll.C:
			if resp, ready := readLogs(); ready {
				return resp, nil
			}
		}
	}
}

// Cancel terminates a queued or running job owned by tenant.
func (s *Scheduler) Cancel(tenant, jobID string) (protocol.JobSnapshot, error) {
	entry, err := s.lookupForTenant(tenant, jobID)
	if err != nil {
		return protocol.JobSnapshot{}, err
	}

	s.mu.Lock()
	for i, q := range s.queue {
		if q == entry {
			s.queue = append(s.queue[:i], s.queue[i+1:]...)
			entry.mu.Lock()
			entry.snap.State = protocol.JobCancelled
			entry.snap.FinishedAt = s.now().Unix()
			snap := entry.snap
			entry.mu.Unlock()
			entry.closeDone()
			s.mu.Unlock()
			_, _ = s.auditLog.Append(audit.Event{
				Action:      "exec.cancel",
				Decision:    "allowed",
				HostID:      snap.HostID,
				Tenant:      snap.Tenant,
				WorkspaceID: entry.req.Attribution.WorkspaceID,
				AgentID:     entry.req.Attribution.AgentID,
				ThreadID:    entry.req.Attribution.ThreadID,
				RequestID:   entry.req.Attribution.RequestID,
				JobID:       jobID,
			})
			return snap, nil
		}
	}
	s.mu.Unlock()

	entry.mu.Lock()
	pgid := entry.pgid
	entry.snap.State = protocol.JobCancelled
	snap := entry.snap
	entry.mu.Unlock()

	if pgid > 0 {
		_ = sys.SignalProcessGroup(pgid, syscall.SIGCONT)
		_ = sys.SignalProcessGroup(pgid, syscall.SIGTERM)
		scheduleGuardedKill(pgid, 3*time.Second, entry.doneCh)
	}
	_, _ = s.auditLog.Append(audit.Event{
		Action:      "exec.cancel",
		Decision:    "allowed",
		HostID:      snap.HostID,
		Tenant:      snap.Tenant,
		WorkspaceID: entry.req.Attribution.WorkspaceID,
		AgentID:     entry.req.Attribution.AgentID,
		ThreadID:    entry.req.Attribution.ThreadID,
		RequestID:   entry.req.Attribution.RequestID,
		JobID:       jobID,
	})

	entry.mu.Lock()
	snap = entry.snap
	entry.mu.Unlock()
	return snap, nil
}

func scheduleGuardedKill(pgid int, delay time.Duration, done <-chan struct{}) {
	go func() {
		timer := time.NewTimer(delay)
		defer timer.Stop()
		select {
		case <-done:
			return
		case <-timer.C:
			select {
			case <-done:
				return
			default:
				_ = sys.SignalProcessGroup(pgid, syscall.SIGKILL)
			}
		}
	}()
}

// dispatch admits queued jobs in DRF fair-share order while memory fits.
func (s *Scheduler) dispatch() {
	for {
		s.mu.Lock()
		if s.draining || len(s.queue) == 0 || s.ladderRung >= 3 {
			s.mu.Unlock()
			return
		}
		freeMem := s.freeBuildMemLocked()
		idx, borrowed := s.pickNextQueuedLocked(freeMem)
		if idx < 0 {
			s.mu.Unlock()
			return
		}
		entry := s.queue[idx]
		s.queue = append(s.queue[:idx], s.queue[idx+1:]...)
		entry.mu.Lock()
		entry.snap.State = protocol.JobRunning
		entry.snap.Borrowed = borrowed
		entry.snap.StartedAt = s.now().Unix()
		entry.lastSampleTime = s.now()
		entry.mu.Unlock()
		s.running = append(s.running, entry)
		s.mu.Unlock()

		s.startProcess(entry)
	}
}

// pickNextQueuedLocked implements the "Who runs next" decision tree from fair-share-slide.html:
// 1. Urgent job waiting? (max 1 active urgent per tenant; least-used/share wins)
// 2. Otherwise: tenants currently below their 1/N guaranteed share go first,
//    then lowest (decayedUsage / shareFraction); ties go to earliest arrival.
// 3. Within the winning tenant, highest LocalRank (lowest number), then FIFO.
// 4. Admit only if MemoryMiB fits freeMem; allow smaller eligible jobs to backfill.
func (s *Scheduler) pickNextQueuedLocked(freeMem int64) (int, bool) {
	// Collect active urgent tenants and current memory held per tenant.
	activeUrgent := make(map[string]bool)
	tenantMem := make(map[string]int64)
	for _, r := range s.running {
		tenantMem[r.snap.Tenant] += r.snap.MemoryMiB
		if r.snap.Priority == protocol.PriorityUrgent {
			activeUrgent[r.snap.Tenant] = true
		}
	}
	poolMem := s.buildPoolMemLocked()

	type candidate struct {
		idx       int
		entry     *jobEntry
		urgent    bool
		belowShare bool
		ratio     float64
		borrowed  bool
	}
	var eligible []candidate
	for i, q := range s.queue {
		if q.snap.MemoryMiB > freeMem {
			continue
		}
		if q.snap.Priority == protocol.PriorityBackground && s.ladderRung >= 2 {
			continue
		}
		isUrgent := q.snap.Priority == protocol.PriorityUrgent && !activeUrgent[q.snap.Tenant]
		share := s.tenantShareLocked(q.snap.Tenant)
		guaranteedMem := int64(float64(poolMem) * share)
		usedByTenant := tenantMem[q.snap.Tenant]
		below := usedByTenant < guaranteedMem
		borrowed := (usedByTenant + q.snap.MemoryMiB) > guaranteedMem
		if borrowed && s.ladderRung >= 2 {
			continue
		}
		usage := s.ledger.Usage(q.snap.Tenant)
		ratio := usage / max(share, 0.01)
		eligible = append(eligible, candidate{
			idx:        i,
			entry:      q,
			urgent:     isUrgent,
			belowShare: below,
			ratio:      ratio,
			borrowed:   borrowed,
		})
	}
	if len(eligible) == 0 {
		return -1, false
	}

	sort.SliceStable(eligible, func(i, j int) bool {
		a, b := eligible[i], eligible[j]
		if a.urgent != b.urgent {
			return a.urgent
		}
		if a.belowShare != b.belowShare {
			return a.belowShare
		}
		if a.entry.snap.Tenant != b.entry.snap.Tenant {
			if a.ratio != b.ratio {
				return a.ratio < b.ratio
			}
			return a.entry.snap.CreatedAt < b.entry.snap.CreatedAt
		}
		// Same tenant: local priority rank reorders ONLY this tenant's own queue.
		if a.entry.req.LocalRank != b.entry.req.LocalRank {
			return a.entry.req.LocalRank < b.entry.req.LocalRank
		}
		return a.entry.snap.CreatedAt < b.entry.snap.CreatedAt
	})
	return eligible[0].idx, eligible[0].borrowed
}

func (s *Scheduler) startProcess(entry *jobEntry) {
	entry.mu.Lock()
	if entry.snap.State == protocol.JobCancelled {
		entry.mu.Unlock()
		s.finishJob(entry, -1, 0, errors.New("cancelled before start"))
		return
	}
	entry.mu.Unlock()

	logFile, err := os.OpenFile(entry.logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		s.finishJob(entry, -1, 0, fmt.Errorf("open log: %w", err))
		return
	}
	logWriter := &cappedLogWriter{f: logFile, limit: s.maxLogBytes}

	var cmd *exec.Cmd
	if len(entry.req.Argv) > 0 {
		cmd = exec.Command(entry.req.Argv[0], entry.req.Argv[1:]...)
	} else {
		cmd = exec.Command("/bin/sh", "-c", entry.req.Command)
	}
	cmd.Dir = entry.req.Cwd
	cmd.Stdout = logWriter
	cmd.Stderr = logWriter
	cmd.Env = buildJobEnv(entry.access.Profile, entry.osUser, entry.req.Env)
	sys.ConfigureCommand(cmd, entry.osUser)

	// Re-check cancellation right before Start().
	entry.mu.Lock()
	if entry.snap.State == protocol.JobCancelled {
		entry.mu.Unlock()
		logFile.Close()
		s.finishJob(entry, -1, 0, errors.New("cancelled before start"))
		return
	}
	entry.mu.Unlock()

	if err := cmd.Start(); err != nil {
		logFile.Close()
		s.finishJob(entry, -1, 0, err)
		return
	}

	pgid := cmd.Process.Pid
	entry.mu.Lock()
	entry.cmd = cmd
	entry.pgid = pgid
	borrowed := entry.snap.Borrowed
	cancelledDuringStart := entry.snap.State == protocol.JobCancelled
	entry.mu.Unlock()

	if cancelledDuringStart {
		_ = sys.SignalProcessGroup(pgid, syscall.SIGCONT)
		_ = sys.SignalProcessGroup(pgid, syscall.SIGTERM)
		scheduleGuardedKill(pgid, 3*time.Second, entry.doneCh)
	} else {
		// Rung 0: Always run builds below interactive/inference priority.
		nice := 5
		if borrowed || entry.req.Priority == protocol.PriorityBackground {
			nice = 15
		}
		_ = sys.ApplyPriority(pgid, nice)
	}

	// Enforce optional timeout, waking paused jobs with SIGCONT before SIGTERM
	// and gating delayed SIGKILL on entry.doneCh so reaped PIDs are never signaled.
	var timeoutTimer *time.Timer
	if entry.req.TimeoutSec > 0 {
		timeoutTimer = time.AfterFunc(time.Duration(entry.req.TimeoutSec)*time.Second, func() {
			select {
			case <-entry.doneCh:
				return
			default:
			}
			_ = sys.SignalProcessGroup(pgid, syscall.SIGCONT)
			_ = sys.SignalProcessGroup(pgid, syscall.SIGTERM)
			scheduleGuardedKill(pgid, 2*time.Second, entry.doneCh)
		})
	}

	go func() {
		defer logFile.Close()
		if timeoutTimer != nil {
			defer timeoutTimer.Stop()
		}
		waitErr := cmd.Wait()
		exitCode := 0
		if waitErr != nil {
			var ee *exec.ExitError
			if errors.As(waitErr, &ee) {
				exitCode = ee.ExitCode()
			} else {
				exitCode = -1
			}
		}
		var procCPUSec float64
		if cmd.ProcessState != nil {
			procCPUSec = cmd.ProcessState.UserTime().Seconds() + cmd.ProcessState.SystemTime().Seconds()
		}
		s.finishJob(entry, exitCode, procCPUSec, waitErr)
	}()
}

func (s *Scheduler) finishJob(entry *jobEntry, exitCode int, procCPUSec float64, runErr error) {
	s.mu.Lock()
	for i, r := range s.running {
		if r == entry {
			s.running = append(s.running[:i], s.running[i+1:]...)
			break
		}
	}
	poolMem := max(s.buildPoolMemLocked(), 1)
	now := s.now()
	s.mu.Unlock()

	// Final DRF charge for elapsed CPU/memory delta so sub-5s jobs are billed accurately.
	entry.mu.Lock()
	started := entry.snap.StartedAt > 0
	prevCPU := entry.lastCPUSec
	prevTime := entry.lastSampleTime
	memLimit := entry.snap.MemoryMiB
	rssMiB := entry.snap.MeasuredRSSMiB
	mult := entry.snap.Priority.CostMultiplier()
	tenant := entry.snap.Tenant
	if procCPUSec > entry.lastCPUSec {
		entry.lastCPUSec = procCPUSec
		entry.snap.CPUTimeSec = procCPUSec
	}
	entry.lastSampleTime = now
	entry.mu.Unlock()

	if started && !prevTime.IsZero() {
		dt := now.Sub(prevTime).Seconds()
		if dt < 0.001 {
			dt = 0.001
		}
		cores := float64(max(runtime.NumCPU(), 1))
		deltaCPU := max(0.0, procCPUSec-prevCPU)
		effectiveMemMiB := max(rssMiB, memLimit)
		cpuShare := (deltaCPU / dt) / cores
		memShare := float64(effectiveMemMiB) / float64(poolMem)
		dominantUnits := max(cpuShare, memShare) * dt * mult
		memGiBSec := (float64(effectiveMemMiB) / 1024.0) * dt
		_ = s.ledger.Charge(tenant, dominantUnits, deltaCPU, 0, memGiBSec)
	}

	entry.mu.Lock()
	if entry.snap.State != protocol.JobCancelled {
		if runErr == nil && exitCode == 0 {
			entry.snap.State = protocol.JobSucceeded
		} else {
			entry.snap.State = protocol.JobFailed
			if runErr != nil {
				entry.snap.Error = runErr.Error()
			}
		}
	}
	code := exitCode
	entry.snap.ExitCode = &code
	entry.snap.FinishedAt = now.Unix()
	if st, err := os.Stat(entry.logPath); err == nil {
		entry.snap.LogBytes = st.Size()
	}
	snap := entry.snap
	entry.mu.Unlock()

	decision := "allowed"
	if snap.State == protocol.JobFailed {
		decision = "error"
	}
	_, _ = s.auditLog.Append(audit.Event{
		Action:      "exec.exit",
		Decision:    decision,
		HostID:      snap.HostID,
		Tenant:      snap.Tenant,
		WorkspaceID: entry.req.Attribution.WorkspaceID,
		AgentID:     entry.req.Attribution.AgentID,
		ThreadID:    entry.req.Attribution.ThreadID,
		RequestID:   entry.req.Attribution.RequestID,
		JobID:       snap.JobID,
		ExitCode:    &code,
		Metadata: map[string]string{
			"state":      string(snap.State),
			"cpuTimeSec": fmt.Sprintf("%.3f", snap.CPUTimeSec),
		},
	})

	entry.closeDone()
	s.dispatch()
}

func (s *Scheduler) sampleAndMaintain() {
	s.mu.Lock()
	now := s.now()
	var effOps []efficiencyOp
	if s.pressureLevel != protocol.PressureGreen && now.After(s.pressureExpires) {
		s.pressureLevel = protocol.PressureGreen
		s.lastCalmAt = now
	}
	if s.pressureLevel == protocol.PressureGreen && s.ladderRung > 0 && now.Sub(s.lastCalmAt) >= calmStepDownInterval {
		s.ladderRung--
		s.lastCalmAt = now
		effOps = s.applyLadderLocked()
	}
	runningCopy := append([]*jobEntry(nil), s.running...)
	poolMem := max(s.buildPoolMemLocked(), 1)
	cores := float64(max(runtime.NumCPU(), 1))
	s.mu.Unlock()

	applyEfficiencyOps(effOps)

	for _, j := range runningCopy {
		j.mu.Lock()
		pgid := j.pgid
		prevCPU := j.lastCPUSec
		prevTime := j.lastSampleTime
		memLimit := j.snap.MemoryMiB
		mult := j.snap.Priority.CostMultiplier()
		tenant := j.snap.Tenant
		hostID := j.snap.HostID
		jobID := j.snap.JobID
		attr := j.req.Attribution
		j.mu.Unlock()

		if pgid <= 0 {
			continue
		}
		usage := sys.MeasureProcessGroup(pgid)
		dt := now.Sub(prevTime).Seconds()
		if dt <= 0 {
			dt = s.sampleTick.Seconds()
		}
		deltaCPU := max(0.0, usage.CPUTimeSec-prevCPU)
		rssMiB := usage.RSSBytes / (1024 * 1024)

		// Dominant Resource Fairness charge: max(cpu_share, mem_share) * dt * priorityMultiplier.
		cpuShare := (deltaCPU / dt) / cores
		memShare := float64(max(rssMiB, memLimit)) / float64(poolMem)
		dominantUnits := max(cpuShare, memShare) * dt * mult
		memGiBSec := (float64(rssMiB) / 1024.0) * dt
		_ = s.ledger.Charge(tenant, dominantUnits, deltaCPU, 0, memGiBSec)

		j.mu.Lock()
		j.lastCPUSec = max(prevCPU, usage.CPUTimeSec)
		j.lastSampleTime = now
		j.snap.CPUTimeSec = j.lastCPUSec
		j.snap.MeasuredRSSMiB = rssMiB
		j.mu.Unlock()

		// Enforce memory budget with a 15% soft cushion before killing the process group.
		if memLimit > 0 && rssMiB > (memLimit*115)/100 {
			_ = sys.SignalProcessGroup(pgid, syscall.SIGKILL)
			_, _ = s.auditLog.Append(audit.Event{
				Action:      "exec.oom_kill",
				Decision:    "denied",
				Reason:      fmt.Sprintf("process tree RSS %d MiB exceeded budget %d MiB", rssMiB, memLimit),
				HostID:      hostID,
				Tenant:      tenant,
				WorkspaceID: attr.WorkspaceID,
				AgentID:     attr.AgentID,
				ThreadID:    attr.ThreadID,
				RequestID:   attr.RequestID,
				JobID:       jobID,
			})
		}
	}
	s.dispatch()
}

// applyLadderLocked applies the 4-rung throttling/pause ladder across active jobs and returns
// efficiency-mode operations to execute outside s.mu and j.mu.
func (s *Scheduler) applyLadderLocked() []efficiencyOp {
	// Sort running newest-first so newest borrowers yield first.
	type sortableJob struct {
		entry     *jobEntry
		startedAt int64
	}
	ordered := make([]sortableJob, 0, len(s.running))
	for _, r := range s.running {
		r.mu.Lock()
		st := r.snap.StartedAt
		r.mu.Unlock()
		ordered = append(ordered, sortableJob{entry: r, startedAt: st})
	}
	sort.Slice(ordered, func(i, j int) bool {
		return ordered[i].startedAt > ordered[j].startedAt
	})

	var effOps []efficiencyOp
	for _, item := range ordered {
		j := item.entry
		j.mu.Lock()
		pgid := j.pgid
		borrowed := j.snap.Borrowed
		bg := j.snap.Priority == protocol.PriorityBackground
		switch s.ladderRung {
		case 0:
			if j.snap.State == protocol.JobPaused {
				_ = sys.SignalProcessGroup(pgid, syscall.SIGCONT)
				j.snap.State = protocol.JobRunning
			}
			if pgid > 0 {
				effOps = append(effOps, efficiencyOp{pgid: pgid, background: false})
			}
		case 1:
			if j.snap.State == protocol.JobPaused {
				_ = sys.SignalProcessGroup(pgid, syscall.SIGCONT)
				j.snap.State = protocol.JobRunning
			}
			if (borrowed || bg) && pgid > 0 {
				effOps = append(effOps, efficiencyOp{pgid: pgid, background: true})
			}
		case 2:
			if borrowed || bg {
				if j.snap.State == protocol.JobRunning {
					_ = sys.SignalProcessGroup(pgid, syscall.SIGSTOP)
					j.snap.State = protocol.JobPaused
				}
			} else if j.snap.State == protocol.JobPaused {
				// Stepping down from Rung 3 -> 2 resumes in-share normal/urgent jobs immediately.
				_ = sys.SignalProcessGroup(pgid, syscall.SIGCONT)
				j.snap.State = protocol.JobRunning
			}
		case 3:
			if j.snap.State == protocol.JobRunning {
				_ = sys.SignalProcessGroup(pgid, syscall.SIGSTOP)
				j.snap.State = protocol.JobPaused
			}
		}
		j.mu.Unlock()
	}
	return effOps
}

func (s *Scheduler) buildPoolMemLocked() int64 {
	pool := s.totalMemMiB - s.reservedOSMiB - s.extReservedMiB
	if pool < 512 {
		return 512
	}
	return pool
}

func (s *Scheduler) freeBuildMemLocked() int64 {
	var used int64
	for _, r := range s.running {
		used += r.snap.MemoryMiB
	}
	free := s.buildPoolMemLocked() - used
	if free < 0 {
		return 0
	}
	return free
}

func (s *Scheduler) tenantShareLocked(tenant string) float64 {
	peers := s.store.ActivePeers()
	weights := make(map[string]float64)
	for _, p := range peers {
		w := p.ShareWeight
		if w <= 0 {
			w = 1.0
		}
		if existing, ok := weights[p.Tenant]; !ok || w > existing {
			weights[p.Tenant] = w
		}
	}
	if _, ok := weights[tenant]; !ok {
		weights[tenant] = 1.0
	}
	var total float64
	for _, w := range weights {
		total += w
	}
	if total <= 0 {
		return 1.0
	}
	return weights[tenant] / total
}

func (s *Scheduler) lookupForTenant(tenant, jobID string) (*jobEntry, error) {
	s.mu.Lock()
	entry, ok := s.jobs[jobID]
	s.mu.Unlock()
	if !ok {
		return nil, fmt.Errorf("job not found: %s", jobID)
	}
	if tenant != "" && entry.snap.Tenant != tenant {
		return nil, errors.New("access denied: job belongs to another tenant")
	}
	return entry, nil
}

func readLogSlice(path string, offset, maxBytes int64) (string, int64, bool) {
	f, err := os.Open(path)
	if err != nil {
		return "", offset, false
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return "", offset, false
	}
	size := st.Size()
	if offset < 0 {
		offset = 0
	}
	if offset >= size {
		return "", size, false
	}
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return "", offset, false
	}
	toRead := min(maxBytes, size-offset)
	buf := make([]byte, toRead)
	n, _ := io.ReadFull(f, buf)
	nextOff := offset + int64(n)
	return string(buf[:n]), nextOff, nextOff < size
}

func isDangerousMultiTenantEnv(key string) bool {
	upper := strings.ToUpper(key)
	if strings.HasPrefix(upper, "LD_") || strings.HasPrefix(upper, "DYLD_") {
		return true
	}
	switch upper {
	case "BASH_ENV", "ENV", "IFS", "GCONV_PATH", "HOSTALIASES",
		"LOCALDOMAIN", "MALLOC_TRACE", "NLSPATH", "RESOLV_HOST_CONF", "RES_OPTIONS":
		return true
	}
	return false
}

func buildJobEnv(prof protocol.ExecutionProfile, osUser *sys.OSUserInfo, callerEnv map[string]string) []string {
	multiTenant := prof == protocol.ProfileMultiTenantSystem || osUser != nil
	env := minimalEnv(osUser, multiTenant)
	for k, v := range callerEnv {
		if k == "" || strings.ContainsRune(k, '=') || strings.ContainsRune(k, 0) || strings.ContainsRune(v, 0) {
			continue
		}
		if multiTenant && isDangerousMultiTenantEnv(k) {
			continue
		}
		env = append(env, k+"="+v)
	}
	return env
}

func minimalEnv(osUser *sys.OSUserInfo, multiTenant bool) []string {
	pathVal := safeDefaultPath
	if !multiTenant {
		if p := os.Getenv("PATH"); p != "" {
			pathVal = p
		}
	}
	home := os.Getenv("HOME")
	userName := os.Getenv("USER")
	if osUser != nil {
		home = osUser.HomeDir
		userName = osUser.Username
	}
	return []string{
		"PATH=" + pathVal,
		"HOME=" + home,
		"USER=" + userName,
		"LANG=en_US.UTF-8",
		"TERM=dumb",
	}
}
