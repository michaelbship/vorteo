package daemon

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os/exec"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/audit"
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
	mu           sync.Mutex
	state        string // "" | "idle" | "checking" | "draining" | "applying" | "applied" | "rolled_back" | "failed"
	lastErr      string
	targetVer    string
	inFlight     bool
	httpClient   *http.Client
	restartFn    func() error
	healthFn     func(ctx context.Context) error
	drainTimeout time.Duration
	rollbackTTL  time.Duration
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

func (d *NodeDaemon) resolveManifestURL(ctx context.Context, req protocol.UpdateRequest) (manifestURL, channel string, err error) {
	cfg := d.Store.Config()
	channel = strings.TrimSpace(req.Channel)
	if channel == "" {
		channel = strings.TrimSpace(cfg.UpdateChannel)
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

	tag, err := d.discoverLatestNodeTag(ctx, channel)
	if err != nil {
		return "", "", err
	}
	return fmt.Sprintf("%s%s/%s.json", officialReleaseBaseURL, tag, channel), channel, nil
}

func (d *NodeDaemon) discoverLatestNodeTag(ctx context.Context, channel string) (string, error) {
	client := d.updater.httpClient
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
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

	d.executeUpdateRequest(w, r.Context(), req, access.Peer.HostID, access.Peer.Tenant)
}

func (d *NodeDaemon) handleLocalUpdate(w http.ResponseWriter, r *http.Request) {
	var req protocol.UpdateRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
		writeJSONError(w, http.StatusBadRequest, "invalid JSON update request")
		return
	}
	d.executeUpdateRequest(w, r.Context(), req, "local-companion", "local")
}

func (d *NodeDaemon) executeUpdateRequest(w http.ResponseWriter, ctx context.Context, req protocol.UpdateRequest, hostID, tenant string) {
	pub, err := d.resolveUpdatePublicKey()
	if err != nil {
		writeJSONError(w, http.StatusPreconditionFailed, err.Error())
		return
	}

	manifestURL, channel, err := d.resolveManifestURL(ctx, req)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}

	d.updater.mu.Lock()
	if d.updater.inFlight {
		target := d.updater.targetVer
		d.updater.mu.Unlock()
		writeJSON(w, http.StatusConflict, protocol.UpdateResponse{
			Accepted:       false,
			Status:         "applying",
			CurrentVersion: BuildVersion,
			TargetVersion:  target,
			Channel:        channel,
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

	fetchCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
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
		msg := fmt.Sprintf("manifest channel %q does not match requested channel %q", payload.Channel, channel)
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
	// Drain queued admission while active jobs finish cleanly.
	prevDraining := d.Scheduler.PressureStatus().Draining
	d.Scheduler.SetDraining(true)
	defer func() {
		if !prevDraining {
			d.Scheduler.SetDraining(false)
		}
	}()

	drainDeadline := time.Now().Add(d.updater.drainTimeout)
	for d.Scheduler.ActiveCount() > 0 && time.Now().Before(drainDeadline) {
		time.Sleep(250 * time.Millisecond)
	}

	d.updater.mu.Lock()
	d.updater.state = "applying"
	httpClient := d.updater.httpClient
	restartFn := d.updater.restartFn
	healthFn := d.updater.healthFn
	rollbackTTL := d.updater.rollbackTTL
	d.updater.mu.Unlock()

	var lastPublishedAt int64
	if prev, err := updater.LoadLastUpdate(d.Store.Root); err == nil && !prev.RolledBack {
		lastPublishedAt = prev.NewPublishedAt
	}

	currentLink := d.Store.Path("current")
	if restartFn == nil {
		restartFn = func() error {
			_, err := sys.RestartRegisteredService()
			return err
		}
	}
	if healthFn == nil {
		healthFn = func(ctx context.Context) error {
			out, err := exec.CommandContext(ctx, currentLink, "version").CombinedOutput()
			if err != nil {
				return fmt.Errorf("%w: %s", err, strings.TrimSpace(string(out)))
			}
			if !strings.Contains(string(out), "vorteo-worker ") && !strings.Contains(string(out), "vorteo-node ") {
				return fmt.Errorf("unexpected version output: %s", strings.TrimSpace(string(out)))
			}
			return nil
		}
	}

	mgr := &updater.Manager{
		ReleasesDir:     d.Store.Path("releases"),
		CurrentLink:     currentLink,
		PrevLink:        d.Store.Path("previous"),
		PubKey:          pub,
		ExpectedChannel: payload.Channel,
		CurrentVersion:  BuildVersion,
		LastPublishedAt: lastPublishedAt,
		RollbackTTL:     rollbackTTL,
		HTTPClient:      httpClient,
		RestartFn:       restartFn,
		HealthFn:        healthFn,
	}

	platformKey := runtime.GOOS + "/" + runtime.GOARCH
	applyCtx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()

	res, err := mgr.ApplyFromManifest(applyCtx, sm, platformKey)
	_ = updater.PersistPendingUpdate(d.Store.Root, res)
	if err != nil {
		finalState := "failed"
		if res.RolledBack {
			finalState = "rolled_back"
		}
		d.setUpdateResult(finalState, err.Error())
		_, _ = d.Audit.Append(audit.Event{
			Action:   "update.failed",
			Decision: "denied",
			Reason:   err.Error(),
			HostID:   hostID,
			Tenant:   tenant,
			Metadata: map[string]string{
				"targetVersion": payload.Version,
				"rolledBack":    boolString(res.RolledBack),
			},
		})
		return
	}

	d.setUpdateResult("applied", "")
	_, _ = d.Audit.Append(audit.Event{
		Action:   "update.applied",
		Decision: "allowed",
		HostID:   hostID,
		Tenant:   tenant,
		Metadata: map[string]string{
			"fromVersion": BuildVersion,
			"toVersion":   res.NewVersion,
		},
	})
}
