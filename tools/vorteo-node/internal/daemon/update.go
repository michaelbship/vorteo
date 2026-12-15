package daemon

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/audit"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/sys"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/updater"
)

// DefaultUpdatePublicKey is injected at release build time via -ldflags from the public
// half of VORTEO_NODE_RELEASE_KEY so release binaries verify official manifests out of the box.
var DefaultUpdatePublicKey = ""

const (
	defaultReleaseRepo     = "terran-labs/vorteo"
	officialReleaseBaseURL = "https://github.com/terran-labs/vorteo/releases/download/"
)

var validNodeTagRE = regexp.MustCompile(`^node-[0-9A-Za-z][0-9A-Za-z._-]{0,95}$`)

// updateCoordinator serializes Host-initiated and local self-update operations.
type updateCoordinator struct {
	mu              sync.Mutex
	state           string // "" | "idle" | "checking" | "draining" | "applying" | "applied" | "rolled_back" | "failed"
	lastErr         string
	targetVer       string
	inFlight        bool
	httpClient      *http.Client
	launchConfirmFn func(prevBin, stateDir string) error
	skipExecCheck   bool
	serviceRegFn    func() bool
	drainTimeout    time.Duration
	rollbackTTL     time.Duration
}

func newUpdateCoordinator() *updateCoordinator {
	return &updateCoordinator{
		state:        "idle",
		drainTimeout: 60 * time.Second,
		rollbackTTL:  60 * time.Second,
	}
}

func (u *updateCoordinator) snapshot() (state, lastErr string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.state == "" {
		return "idle", u.lastErr
	}
	return u.state, u.lastErr
}

// ValidateManifestURL ensures a remote Host can only request manifests from official
// terran-labs/vorteo node-* GitHub Releases or the Worker's explicitly configured URL.
func ValidateManifestURL(rawURL, configuredURL string) error {
	if err := updater.ValidateDownloadURL(rawURL); err != nil {
		return err
	}
	if configuredURL != "" && rawURL == configuredURL {
		return nil
	}
	if strings.HasPrefix(rawURL, officialReleaseBaseURL) {
		rest := strings.TrimPrefix(rawURL, officialReleaseBaseURL)
		for _, suffix := range []string{"/beta.json", "/stable.json"} {
			if strings.HasSuffix(rest, suffix) {
				tag := strings.TrimSuffix(rest, suffix)
				if validNodeTagRE.MatchString(tag) {
					return nil
				}
			}
		}
	}
	return fmt.Errorf("manifest URL %q is not an allowlisted Vorteo Worker release manifest", rawURL)
}

func (d *NodeDaemon) resolveUpdatePublicKey() (ed25519.PublicKey, error) {
	cfg := d.Store.Config()
	pk := strings.TrimSpace(cfg.UpdatePublicKey)
	if pk == "" {
		pk = strings.TrimSpace(DefaultUpdatePublicKey)
	}
	if pk == "" {
		return nil, errors.New("no trusted Ed25519 update public key configured on this Worker")
	}
	return updater.ParseHexPubKey(pk)
}

func (d *NodeDaemon) resolveManifestURL(ctx context.Context, req protocol.UpdateRequest, isRemote bool) (manifestURL, channel string, err error) {
	cfg := d.Store.Config()
	cfgChannel := strings.TrimSpace(cfg.UpdateChannel)
	reqChannel := strings.TrimSpace(req.Channel)

	// S2: A remote Host cannot switch the Worker to a different update channel than configured locally.
	if isRemote && reqChannel != "" && cfgChannel != "" && reqChannel != cfgChannel {
		return "", "", fmt.Errorf("requested channel %q does not match Worker's configured channel %q", reqChannel, cfgChannel)
	}

	channel = reqChannel
	if channel == "" {
		channel = cfgChannel
	}
	if channel == "" {
		channel = "beta"
	}
	if channel != "beta" && channel != "stable" {
		return "", "", fmt.Errorf("invalid update channel %q: must be beta or stable", channel)
	}

	if u := strings.TrimSpace(req.ManifestURL); u != "" {
		if err := ValidateManifestURL(u, cfg.UpdateManifestURL); err != nil {
			return "", "", err
		}
		return u, channel, nil
	}

	if tag := strings.TrimSpace(req.Tag); tag != "" {
		if !validNodeTagRE.MatchString(tag) {
			return "", "", fmt.Errorf("invalid Worker release tag %q", tag)
		}
		return fmt.Sprintf("%s%s/%s.json", officialReleaseBaseURL, tag, channel), channel, nil
	}

	if cfg.UpdateManifestURL != "" {
		if err := ValidateManifestURL(cfg.UpdateManifestURL, cfg.UpdateManifestURL); err != nil {
			return "", "", err
		}
		return cfg.UpdateManifestURL, channel, nil
	}

	discCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	tag, err := d.discoverLatestNodeTag(discCtx, channel)
	if err != nil {
		return "", "", err
	}
	return fmt.Sprintf("%s%s/%s.json", officialReleaseBaseURL, tag, channel), channel, nil
}

func (d *NodeDaemon) discoverLatestNodeTag(ctx context.Context, channel string) (string, error) {
	client := d.updater.httpClient
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	for page := 1; page <= 5; page++ {
		apiURL := fmt.Sprintf("https://api.github.com/repos/%s/releases?per_page=100&page=%d", defaultReleaseRepo, page)
		httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, apiURL, nil)
		if err != nil {
			return "", err
		}
		httpReq.Header.Set("Accept", "application/vnd.github+json")
		httpReq.Header.Set("User-Agent", "vorteo-worker/"+BuildVersion)
		resp, err := client.Do(httpReq)
		if err != nil {
			return "", err
		}
		if resp.StatusCode != http.StatusOK {
			resp.Body.Close()
			return "", fmt.Errorf("GitHub releases API returned HTTP %d", resp.StatusCode)
		}
		var releases []struct {
			TagName string `json:"tag_name"`
			Draft   bool   `json:"draft"`
		}
		err = json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&releases)
		resp.Body.Close()
		if err != nil {
			return "", err
		}
		for _, r := range releases {
			if r.Draft || !strings.HasPrefix(r.TagName, "node-") {
				continue
			}
			isBeta := strings.Contains(r.TagName, "-beta.")
			if channel == "beta" && isBeta {
				return r.TagName, nil
			}
			if channel == "stable" && !isBeta {
				return r.TagName, nil
			}
		}
		if len(releases) < 100 {
			break
		}
	}
	return "", fmt.Errorf("no published node-* release found for channel %q", channel)
}

// verifySelfUpdateRuntime checks S3 preconditions: the running binary resolves through
// <stateDir>/current and a managed background service (launchd / systemd) is registered.
func (d *NodeDaemon) verifySelfUpdateRuntime() error {
	if !d.updater.skipExecCheck {
		currentLink := d.Store.Path("current")
		curTarget, err := filepath.EvalSymlinks(currentLink)
		if err != nil {
			return fmt.Errorf("cannot self-update: %s symlink missing or broken (%v)", currentLink, err)
		}
		exePath, err := os.Executable()
		if err != nil {
			return fmt.Errorf("cannot self-update: resolve current executable: %v", err)
		}
		exeResolved, err := filepath.EvalSymlinks(exePath)
		if err != nil {
			return fmt.Errorf("cannot self-update: resolve executable symlink: %v", err)
		}
		if curTarget != exeResolved {
			return fmt.Errorf("cannot self-update: running executable (%s) does not match %s (%s)", exeResolved, currentLink, curTarget)
		}
	}

	serviceCheck := d.updater.serviceRegFn
	if serviceCheck == nil {
		serviceCheck = sys.IsServiceRegistered
	}
	if !serviceCheck() {
		return errors.New("cannot self-update: no registered launchd/systemd service found for this Worker")
	}
	return nil
}

func (d *NodeDaemon) handleUpdate(w http.ResponseWriter, r *http.Request) {
	access, err := d.accessFor(r)
	if err != nil {
		writeJSONError(w, http.StatusForbidden, err.Error())
		return
	}
	cfg := d.Store.Config()
	if !cfg.HostUpdatesAllowed() {
		_, _ = d.Audit.Append(audit.Event{
			Action:   "update.requested",
			Decision: "denied",
			Reason:   "host-initiated updates disabled by Worker policy",
			HostID:   access.Peer.HostID,
			Tenant:   access.Peer.Tenant,
		})
		writeJSONError(w, http.StatusForbidden, "host-initiated updates are disabled on this Worker")
		return
	}
	// Accept peers with explicit self_update capability or existing full-user drain capability.
	if err := access.RequireCapability(protocol.CapSelfUpdate); err != nil {
		if drainErr := access.RequireCapability(protocol.CapDrain); drainErr != nil {
			writeJSONError(w, http.StatusForbidden, "peer lacks self_update or drain capability")
			return
		}
	}

	var req protocol.UpdateRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
		writeJSONError(w, http.StatusBadRequest, "invalid JSON update request")
		return
	}

	d.executeUpdateRequest(w, r.Context(), req, access.Peer.HostID, access.Peer.Tenant, true)
}

func (d *NodeDaemon) handleLocalUpdate(w http.ResponseWriter, r *http.Request) {
	var req protocol.UpdateRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
		writeJSONError(w, http.StatusBadRequest, "invalid JSON update request")
		return
	}
	d.executeUpdateRequest(w, r.Context(), req, "local-companion", "local", false)
}

type localUpdateReport struct {
	Outcome     string `json:"outcome"` // "applied" | "rolled_back" | "failed"
	FromVersion string `json:"fromVersion,omitempty"`
	ToVersion   string `json:"toVersion,omitempty"`
	HostID      string `json:"hostId,omitempty"`
	Tenant      string `json:"tenant,omitempty"`
	Error       string `json:"error,omitempty"`
}

func (d *NodeDaemon) handleLocalUpdateReport(w http.ResponseWriter, r *http.Request) {
	var rep localUpdateReport
	if err := json.NewDecoder(io.LimitReader(r.Body, 16*1024)).Decode(&rep); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid update report JSON")
		return
	}
	switch rep.Outcome {
	case "applied":
		d.setUpdateResult("applied", "")
		_, _ = d.Audit.Append(audit.Event{
			Action:   "update.applied",
			Decision: "allowed",
			HostID:   rep.HostID,
			Tenant:   rep.Tenant,
			Metadata: map[string]string{
				"fromVersion": rep.FromVersion,
				"toVersion":   rep.ToVersion,
			},
		})
	case "rolled_back", "failed":
		d.setUpdateResult(rep.Outcome, rep.Error)
		_, _ = d.Audit.Append(audit.Event{
			Action:   "update.failed",
			Decision: "denied",
			Reason:   rep.Error,
			HostID:   rep.HostID,
			Tenant:   rep.Tenant,
			Metadata: map[string]string{
				"targetVersion": rep.ToVersion,
				"rolledBack":    boolString(rep.Outcome == "rolled_back"),
			},
		})
	default:
		writeJSONError(w, http.StatusBadRequest, "unknown update report outcome")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (d *NodeDaemon) executeUpdateRequest(w http.ResponseWriter, ctx context.Context, req protocol.UpdateRequest, hostID, tenant string, isRemote bool) {
	pub, err := d.resolveUpdatePublicKey()
	if err != nil {
		writeJSONError(w, http.StatusPreconditionFailed, err.Error())
		return
	}

	if !req.DryRun {
		if err := d.verifySelfUpdateRuntime(); err != nil {
			writeJSONError(w, http.StatusPreconditionFailed, err.Error())
			return
		}
	}

	// Acquire inFlight lock BEFORE GitHub API discovery or manifest fetch so concurrent
	// update calls never stampede the GitHub API.
	d.updater.mu.Lock()
	if d.updater.inFlight {
		target := d.updater.targetVer
		d.updater.mu.Unlock()
		writeJSON(w, http.StatusConflict, protocol.UpdateResponse{
			Accepted:       false,
			Status:         "applying",
			CurrentVersion: BuildVersion,
			TargetVersion:  target,
			Message:        "an update is already in progress",
		})
		return
	}
	d.updater.inFlight = true
	d.updater.state = "checking"
	d.updater.lastErr = ""
	d.updater.mu.Unlock()

	handedOff := false
	defer func() {
		if !handedOff {
			d.updater.mu.Lock()
			d.updater.inFlight = false
			d.updater.mu.Unlock()
		}
	}()

	manifestURL, channel, err := d.resolveManifestURL(ctx, req, isRemote)
	if err != nil {
		d.setUpdateResult("idle", "")
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}

	fetchCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	sm, err := updater.FetchSignedManifest(fetchCtx, d.updater.httpClient, manifestURL)
	if err != nil {
		d.setUpdateResult("failed", err.Error())
		writeJSONError(w, http.StatusBadGateway, fmt.Sprintf("fetch manifest failed: %v", err))
		return
	}
	payload, err := updater.VerifyManifest(sm, pub)
	if err != nil {
		d.setUpdateResult("failed", err.Error())
		_, _ = d.Audit.Append(audit.Event{
			Action:   "update.requested",
			Decision: "denied",
			Reason:   fmt.Sprintf("manifest verification failed: %v", err),
			HostID:   hostID,
			Tenant:   tenant,
		})
		writeJSONError(w, http.StatusBadRequest, fmt.Sprintf("manifest signature invalid: %v", err))
		return
	}
	if payload.Channel != channel {
		msg := fmt.Sprintf("manifest channel %q does not match expected channel %q", payload.Channel, channel)
		d.setUpdateResult("failed", msg)
		writeJSONError(w, http.StatusBadRequest, msg)
		return
	}

	if updater.CompareVersions(payload.Version, BuildVersion) <= 0 {
		d.setUpdateResult("idle", "")
		writeJSON(w, http.StatusOK, protocol.UpdateResponse{
			Accepted:       false,
			Status:         "up_to_date",
			CurrentVersion: BuildVersion,
			TargetVersion:  payload.Version,
			Channel:        payload.Channel,
			Message:        "Worker is already up to date",
		})
		return
	}

	if req.DryRun {
		d.setUpdateResult("idle", "")
		writeJSON(w, http.StatusOK, protocol.UpdateResponse{
			Accepted:       false,
			Status:         "update_available",
			CurrentVersion: BuildVersion,
			TargetVersion:  payload.Version,
			Channel:        payload.Channel,
			Message:        fmt.Sprintf("verified signed update %s available", payload.Version),
		})
		return
	}

	d.updater.mu.Lock()
	d.updater.state = "draining"
	d.updater.targetVer = payload.Version
	d.updater.lastErr = ""
	d.updater.mu.Unlock()
	handedOff = true

	_, _ = d.Audit.Append(audit.Event{
		Action:   "update.requested",
		Decision: "allowed",
		HostID:   hostID,
		Tenant:   tenant,
		Metadata: map[string]string{
			"fromVersion": BuildVersion,
			"toVersion":   payload.Version,
			"channel":     payload.Channel,
		},
	})

	go d.applySignedUpdateAsync(sm, payload, pub, hostID, tenant)

	writeJSON(w, http.StatusAccepted, protocol.UpdateResponse{
		Accepted:       true,
		Status:         "applying",
		CurrentVersion: BuildVersion,
		TargetVersion:  payload.Version,
		Channel:        payload.Channel,
		Message:        fmt.Sprintf("draining active jobs and applying verified update %s", payload.Version),
	})
}

func (d *NodeDaemon) setUpdateResult(state, errMsg string) {
	d.updater.mu.Lock()
	d.updater.state = state
	d.updater.lastErr = errMsg
	d.updater.inFlight = false
	d.updater.mu.Unlock()
}

func (d *NodeDaemon) applySignedUpdateAsync(sm updater.SignedManifest, payload updater.ManifestPayload, pub ed25519.PublicKey, hostID, tenant string) {
	// Pause only update admission so releasing never clears a Host's remote POST /v1/drain.
	d.Scheduler.SetUpdateDraining(true)
	defer d.Scheduler.SetUpdateDraining(false)

	drainDeadline := time.Now().Add(d.updater.drainTimeout)
	for d.Scheduler.ActiveCount() > 0 && time.Now().Before(drainDeadline) {
		time.Sleep(250 * time.Millisecond)
	}
	// B3: Fail closed if active jobs remain after the drain timeout — never kill running jobs.
	if active := d.Scheduler.ActiveCount(); active > 0 {
		errMsg := fmt.Sprintf("drain timed out with %d active jobs", active)
		d.setUpdateResult("failed", errMsg)
		_, _ = d.Audit.Append(audit.Event{
			Action:   "update.failed",
			Decision: "denied",
			Reason:   errMsg,
			HostID:   hostID,
			Tenant:   tenant,
			Metadata: map[string]string{
				"targetVersion": payload.Version,
				"rolledBack":    "false",
			},
		})
		return
	}

	d.updater.mu.Lock()
	d.updater.state = "applying"
	httpClient := d.updater.httpClient
	launchConfirmFn := d.updater.launchConfirmFn
	rollbackTTL := d.updater.rollbackTTL
	d.updater.mu.Unlock()

	if rollbackTTL <= 0 {
		rollbackTTL = 60 * time.Second
	}

	var lastPublishedAt int64
	if prev, err := updater.LoadLastUpdate(d.Store.Root); err == nil && !prev.RolledBack {
		lastPublishedAt = prev.NewPublishedAt
	}

	currentLink := d.Store.Path("current")
	prevLink := d.Store.Path("previous")
	mgr := &updater.Manager{
		ReleasesDir:     d.Store.Path("releases"),
		CurrentLink:     currentLink,
		PrevLink:        prevLink,
		PubKey:          pub,
		ExpectedChannel: payload.Channel,
		CurrentVersion:  BuildVersion,
		LastPublishedAt: lastPublishedAt,
		HTTPClient:      httpClient,
	}

	platformKey := runtime.GOOS + "/" + runtime.GOARCH
	stageCtx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()

	staged, err := mgr.StageFromManifest(stageCtx, sm, platformKey)
	if err != nil {
		d.recordAsyncFailure(payload.Version, hostID, tenant, false, err.Error())
		return
	}
	if staged.PreviousTarget == "" {
		d.recordAsyncFailure(payload.Version, hostID, tenant, false, "missing previous target on current symlink")
		return
	}

	// Persist PendingTransition BEFORE swapping symlinks so the detached confirm process
	// has authoritative rollback metadata even if this daemon is killed mid-transition.
	now := time.Now()
	pt := updater.PendingTransition{
		AttemptID:         fmt.Sprintf("upd-%d", now.UnixNano()),
		PreviousTarget:    staged.PreviousTarget,
		PreviousVersion:   BuildVersion,
		TargetTarget:      staged.NewTarget,
		TargetVersion:     staged.NewVersion,
		TargetPublishedAt: staged.NewPublishedAt,
		Channel:           payload.Channel,
		HostID:            hostID,
		Tenant:            tenant,
		StartedAt:         now.Unix(),
		DeadlineAt:        now.Add(rollbackTTL).Unix(),
	}
	if err := updater.SavePendingTransition(d.Store.Root, pt); err != nil {
		d.recordAsyncFailure(payload.Version, hostID, tenant, false, fmt.Sprintf("save pending update marker: %v", err))
		return
	}

	_ = updater.AtomicSymlink(staged.PreviousTarget, prevLink)
	if err := updater.AtomicSymlink(staged.NewTarget, currentLink); err != nil {
		_ = updater.ClearPendingTransition(d.Store.Root)
		d.recordAsyncFailure(payload.Version, hostID, tenant, false, fmt.Sprintf("swap current symlink: %v", err))
		return
	}

	if launchConfirmFn == nil {
		launchConfirmFn = sys.LaunchDetachedConfirm
	}
	if err := launchConfirmFn(staged.PreviousTarget, d.Store.Root); err != nil {
		// Restore current immediately because the detached confirm helper never started.
		_ = updater.AtomicSymlink(staged.PreviousTarget, currentLink)
		_ = updater.ClearPendingTransition(d.Store.Root)
		d.recordAsyncFailure(payload.Version, hostID, tenant, true, fmt.Sprintf("launch detached confirm helper: %v", err))
		return
	}
}

func (d *NodeDaemon) recordAsyncFailure(targetVersion, hostID, tenant string, rolledBack bool, errMsg string) {
	state := "failed"
	if rolledBack {
		state = "rolled_back"
	}
	d.setUpdateResult(state, errMsg)
	_, _ = d.Audit.Append(audit.Event{
		Action:   "update.failed",
		Decision: "denied",
		Reason:   errMsg,
		HostID:   hostID,
		Tenant:   tenant,
		Metadata: map[string]string{
			"targetVersion": targetVersion,
			"rolledBack":    boolString(rolledBack),
		},
	})
}

// ConfirmHooks customizes restart/health probing in tests; production uses real OS services
// and live socket + mTLS probes.
type ConfirmHooks struct {
	RestartFn    func() (bool, error)
	ProbeFn      func(ctx context.Context, store *identity.Store, expectedVersion string) error
	PollEvery    time.Duration
	RollbackWait time.Duration
}

// RunDetachedUpdateConfirm executes OUTSIDE the restarting Worker service (launched via
// launchd transient job on macOS or systemd-run transient unit on Linux using the previous
// known-good binary). It restarts the service, verifies live serving health and target version
// on both control.sock and mTLS /v1/health, and atomically rolls back if verification fails.
func RunDetachedUpdateConfirm(ctx context.Context, stateDir string, hooks *ConfirmHooks) error {
	defer sys.CleanupDetachedConfirm(stateDir)

	pt, err := updater.LoadPendingTransition(stateDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("load pending update: %w", err)
	}
	store, err := identity.Open(stateDir)
	if err != nil {
		return fmt.Errorf("open worker state: %w", err)
	}

	restartFn := sys.RestartRegisteredService
	probeFn := ProbeLiveDaemonVersion
	pollEvery := 300 * time.Millisecond
	rollbackWait := 15 * time.Second
	if hooks != nil {
		if hooks.RestartFn != nil {
			restartFn = hooks.RestartFn
		}
		if hooks.ProbeFn != nil {
			probeFn = hooks.ProbeFn
		}
		if hooks.PollEvery > 0 {
			pollEvery = hooks.PollEvery
		}
		if hooks.RollbackWait > 0 {
			rollbackWait = hooks.RollbackWait
		}
	}

	var failureCause error
	restarted, rErr := restartFn()
	if rErr != nil {
		failureCause = fmt.Errorf("restart service: %w", rErr)
	} else if !restarted {
		failureCause = errors.New("no registered service was restarted")
	}

	if failureCause == nil {
		deadline := time.Unix(pt.DeadlineAt, 0)
		if time.Until(deadline) <= 0 {
			deadline = time.Now().Add(5 * time.Second)
		}
		waitCtx, cancel := context.WithDeadline(ctx, deadline)
		failureCause = waitForLiveVersion(waitCtx, store, pt.TargetVersion, pollEvery, probeFn)
		cancel()
	}

	if failureCause == nil {
		res := updater.ApplyResult{
			PreviousTarget: pt.PreviousTarget,
			NewVersion:     pt.TargetVersion,
			NewPublishedAt: pt.TargetPublishedAt,
			NewTarget:      pt.TargetTarget,
			RolledBack:     false,
		}
		_ = updater.PersistPendingUpdate(stateDir, res)
		_ = postLocalUpdateReport(LocalControlSocketPath(stateDir), localUpdateReport{
			Outcome:     "applied",
			FromVersion: pt.PreviousVersion,
			ToVersion:   pt.TargetVersion,
			HostID:      pt.HostID,
			Tenant:      pt.Tenant,
		})
		_ = updater.ClearPendingTransition(stateDir)
		return nil
	}

	// Verification failed: roll back current symlink to previous known-good binary and restart!
	currentLink := store.Path("current")
	rolledBack := false
	if pt.PreviousTarget != "" {
		if rbErr := updater.AtomicSymlink(pt.PreviousTarget, currentLink); rbErr == nil {
			rolledBack = true
			_, _ = restartFn()
			rbCtx, rbCancel := context.WithTimeout(ctx, rollbackWait)
			_ = waitForLiveVersion(rbCtx, store, pt.PreviousVersion, pollEvery, probeFn)
			rbCancel()
		}
	}

	res := updater.ApplyResult{
		PreviousTarget: pt.PreviousTarget,
		NewVersion:     pt.TargetVersion,
		NewPublishedAt: pt.TargetPublishedAt,
		NewTarget:      pt.TargetTarget,
		RolledBack:     rolledBack,
		Error:          failureCause.Error(),
	}
	_ = updater.PersistPendingUpdate(stateDir, res)
	outcome := "failed"
	if rolledBack {
		outcome = "rolled_back"
	}
	_ = postLocalUpdateReport(LocalControlSocketPath(stateDir), localUpdateReport{
		Outcome:     outcome,
		FromVersion: pt.PreviousVersion,
		ToVersion:   pt.TargetVersion,
		HostID:      pt.HostID,
		Tenant:      pt.Tenant,
		Error:       failureCause.Error(),
	})
	_ = updater.ClearPendingTransition(stateDir)
	return failureCause
}

func waitForLiveVersion(
	ctx context.Context,
	store *identity.Store,
	expectedVersion string,
	pollEvery time.Duration,
	probeFn func(ctx context.Context, store *identity.Store, expectedVersion string) error,
) error {
	var lastErr error
	ticker := time.NewTicker(pollEvery)
	defer ticker.Stop()
	for {
		pCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		err := probeFn(pCtx, store, expectedVersion)
		cancel()
		if err == nil {
			return nil
		}
		lastErr = err
		select {
		case <-ctx.Done():
			if lastErr != nil {
				return lastErr
			}
			return ctx.Err()
		case <-ticker.C:
		}
	}
}

// ProbeLiveDaemonVersion verifies B2: the running daemon actually answers live requests on
// its private control socket AND (when inbound listening is enabled) on self-pinned mTLS
// /v1/health, matching nodeId, fingerprint, profile, and exact target version.
func ProbeLiveDaemonVersion(ctx context.Context, store *identity.Store, expectedVersion string) error {
	cfg := store.Config()

	// 1. Verify private Unix control socket (/local/status).
	sockPath := LocalControlSocketPath(store.Root)
	unixClient := &http.Client{
		Timeout: 2 * time.Second,
		Transport: &http.Transport{
			DialContext: func(dCtx context.Context, _, _ string) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(dCtx, "unix", sockPath)
			},
		},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://unix/local/status", nil)
	if err != nil {
		return err
	}
	resp, err := unixClient.Do(req)
	if err != nil {
		return fmt.Errorf("control socket /local/status unreachable: %w", err)
	}
	var localSt LocalStatusResponse
	decErr := json.NewDecoder(io.LimitReader(resp.Body, 256*1024)).Decode(&localSt)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || decErr != nil {
		return fmt.Errorf("control socket /local/status bad response (http %d, err=%v)", resp.StatusCode, decErr)
	}
	if !localSt.OK || localSt.NodeID != cfg.NodeID || localSt.Fingerprint != store.FP || localSt.Profile != cfg.Profile {
		return fmt.Errorf("control socket identity mismatch (nodeId=%s profile=%s)", localSt.NodeID, localSt.Profile)
	}
	if expectedVersion != "" && localSt.Version != expectedVersion {
		return fmt.Errorf("control socket reports version %q, want %q", localSt.Version, expectedVersion)
	}

	// 2. When inbound listener is configured, also verify self-pinned mTLS /v1/health.
	addr := strings.TrimSpace(cfg.ListenAddr)
	if addr != "" && addr != "none" {
		host, port, splitErr := net.SplitHostPort(addr)
		if splitErr != nil {
			return fmt.Errorf("invalid listenAddr %q: %w", addr, splitErr)
		}
		if host == "" || host == "0.0.0.0" || host == "::" {
			host = "127.0.0.1"
		}
		certPEM, err := store.CertPEM()
		if err != nil {
			return fmt.Errorf("read cert: %w", err)
		}
		tlsCfg, err := store.ClientTLSConfig(store.FP, certPEM)
		if err != nil {
			return fmt.Errorf("self-pinned tls config: %w", err)
		}
		tlsClient := &http.Client{
			Timeout: 2 * time.Second,
			Transport: &http.Transport{
				TLSClientConfig: tlsCfg,
			},
		}
		defer tlsClient.CloseIdleConnections()
		hReq, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://"+net.JoinHostPort(host, port)+"/v1/health", nil)
		if err != nil {
			return err
		}
		hResp, err := tlsClient.Do(hReq)
		if err != nil {
			return fmt.Errorf("mTLS /v1/health unreachable: %w", err)
		}
		var health HealthResponse
		hDecErr := json.NewDecoder(io.LimitReader(hResp.Body, 64*1024)).Decode(&health)
		hResp.Body.Close()
		if hResp.StatusCode != http.StatusOK || hDecErr != nil {
			return fmt.Errorf("mTLS /v1/health bad response (http %d, err=%v)", hResp.StatusCode, hDecErr)
		}
		if !health.OK || health.NodeID != cfg.NodeID || health.Fingerprint != store.FP || health.Profile != cfg.Profile {
			return fmt.Errorf("mTLS /v1/health identity mismatch (nodeId=%s profile=%s)", health.NodeID, health.Profile)
		}
		if expectedVersion != "" && health.Version != expectedVersion {
			return fmt.Errorf("mTLS /v1/health reports version %q, want %q", health.Version, expectedVersion)
		}
	}
	return nil
}

func postLocalUpdateReport(sockPath string, rep localUpdateReport) error {
	raw, err := json.Marshal(rep)
	if err != nil {
		return err
	}
	client := &http.Client{
		Timeout: 3 * time.Second,
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(ctx, "unix", sockPath)
			},
		},
	}
	resp, err := client.Post("http://unix/local/update-report", "application/json", bytes.NewReader(raw))
	if err != nil {
		return err
	}
	resp.Body.Close()
	return nil
}
