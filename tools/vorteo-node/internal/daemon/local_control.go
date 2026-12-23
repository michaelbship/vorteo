package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/audit"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/sched"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/sys"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/updater"
)

// LocalPeerSummary reports a linked Host's recent connection state for local companions.
type LocalPeerSummary struct {
	HostID         string `json:"hostId"`
	Label          string `json:"label"`
	Connected      bool   `json:"connected"`
	LastSeenAt     int64  `json:"lastSeenAt"`
	LastSeenAgoSec int64  `json:"lastSeenAgoSec"`
}

// LocalStatusResponse is served over the private 0600 Unix domain control socket
// (<stateDir>/control.sock) for local companions such as the macOS menu bar app.
type LocalStatusResponse struct {
	OK                   bool                      `json:"ok"`
	NodeID               string                    `json:"nodeId"`
	Name                 string                    `json:"name"`
	Version              string                    `json:"version"`
	Profile              protocol.ExecutionProfile `json:"profile"`
	Fingerprint          string                    `json:"fingerprint"`
	ListenAddr           string                    `json:"listenAddr"`
	Endpoint             string                    `json:"endpoint,omitempty"`
	StateDir             string                    `json:"stateDir"`
	PID                  int                       `json:"pid"`
	ActivePeers          int                       `json:"activePeers"`
	Peers                []LocalPeerSummary        `json:"peers,omitempty"`
	Draining             bool                      `json:"draining"`
	CanCancelRunning     bool                      `json:"canCancelRunning"`
	LocalPaused          bool                      `json:"localPaused"`
	BatteryPaused        bool                      `json:"batteryPaused"`
	PauseOnBattery       bool                      `json:"pauseOnBattery"`
	KeepAwakeOnAC        bool                      `json:"keepAwakeOnAC"`
	AwakeAssertionActive bool                      `json:"awakeAssertionActive"`
	SystemPowerPolicy    *sys.SystemPowerPolicy    `json:"systemPowerPolicy,omitempty"`
	CanFollowHostRelease bool                      `json:"canFollowHostRelease"`
	FollowHostRelease    bool                      `json:"followHostRelease"`
	HostReleaseAvailable string                    `json:"hostReleaseAvailable,omitempty"`
	AllowHostUpdates     bool                      `json:"allowHostUpdates"`
	UpdateState          string                    `json:"updateState,omitempty"`
	UpdateError          string                    `json:"updateError,omitempty"`
	CompanionState       string                    `json:"companionState,omitempty"`
	CompanionNote        string                    `json:"companionNote,omitempty"`
	Power                sys.PowerStatus           `json:"power"`
	ActiveJobs           int                       `json:"activeJobs"`
	QueuedJobs           int                       `json:"queuedJobs"`
	PausedJobs           int                       `json:"pausedJobs"`
	WorkerRSSMiB         int64                     `json:"workerRssMiB"`
	CPUCores             int                       `json:"cpuCores"`
	Load1                float64                   `json:"load1"`
	Load5                float64                   `json:"load5"`
	TotalMemoryMiB       int64                     `json:"totalMemoryMiB"`
	FreeMemoryMiB        int64                     `json:"freeMemoryMiB"`
	DiskFreeBytes        int64                     `json:"diskFreeBytes"`
	MinFreeDiskBytes     int64                     `json:"minFreeDiskBytes"`
	MaxMemoryPercent     int                       `json:"maxMemoryPercent"` // 100 = uncapped
	MaxCPUPercent        int                       `json:"maxCpuPercent"`    // 100 = uncapped
	MaxDiskPercent       int                       `json:"maxDiskPercent"`   // 100 = uncapped
	ResourceCaps         *sched.ResourceCaps       `json:"resourceCaps,omitempty"`
	Pressure             protocol.PressureLevel    `json:"pressure"`
	LadderRung           int                       `json:"ladderRung"`
	Governor             string                    `json:"governor"`
	Jobs                 []sched.LocalJobSummary   `json:"jobs"`
	ObservedAt           int64                     `json:"observedAt"`
}

// LocalControlSocketPath returns the default private Unix domain socket path for a state dir.
func LocalControlSocketPath(stateDir string) string {
	return filepath.Join(stateDir, "control.sock")
}

// StartLocalControl starts an HTTP server on a private 0600 Unix domain socket inside the
// Worker's 0700 state directory. Access is restricted by OS filesystem permissions to the
// local user account; no network port is opened.
func (d *NodeDaemon) StartLocalControl(ctx context.Context, sockPath string) error {
	if sockPath == "" {
		sockPath = LocalControlSocketPath(d.Store.Root)
	}
	if err := os.MkdirAll(filepath.Dir(sockPath), 0700); err != nil {
		return err
	}
	_ = os.Remove(sockPath)
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		return err
	}
	if err := os.Chmod(sockPath, 0600); err != nil {
		_ = ln.Close()
		_ = os.Remove(sockPath)
		return err
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /local/status", d.handleLocalStatus)
	mux.HandleFunc("POST /local/pause", d.handleLocalPause)
	mux.HandleFunc("POST /local/cancel-running", d.handleLocalCancelRunning)
	mux.HandleFunc("POST /local/preferences", d.handleLocalPreferences)
	mux.HandleFunc("POST /local/update", d.handleLocalUpdate)

	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}

	go func() {
		<-ctx.Done()
		shutCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutCtx)
		_ = os.Remove(sockPath)
	}()

	go func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("warning: local control socket error: %v", err)
		}
	}()
	return nil
}

func (d *NodeDaemon) buildLocalStatus() LocalStatusResponse {
	cfg := d.Store.Config()
	tel := sys.CollectTelemetry(d.Store.Root)
	// The maintenance loop probes the power source; a status poll reuses its reading.
	power, batteryPaused := d.Scheduler.PowerPolicy()
	ps := d.Scheduler.PressureStatus()
	govName := d.Scheduler.GovernorName()
	if govName == "" {
		govName = "none"
	}
	if sharedFree := d.Scheduler.GovernorSharedDiskFree(); sharedFree > 0 && (tel.DiskFreeBytes == 0 || sharedFree < tel.DiskFreeBytes) {
		tel.DiskFreeBytes = sharedFree
	}
	updateState, updateErr := d.updater.snapshot()
	caps := d.Scheduler.ResourceCaps()
	now := time.Now()
	peers := d.peerConnectionSnapshots(now)
	sysPolicy := sys.CollectSystemPowerPolicy(d.Scheduler.AwakeAssertionPID())
	var compState, compNote string
	if comp := updater.LoadCompanionSync(d.Store.Root); comp != nil {
		compState = comp.State
		compNote = comp.Note
	}
	return LocalStatusResponse{
		OK:                   true,
		NodeID:               cfg.NodeID,
		Name:                 cfg.Name,
		Version:              BuildVersion,
		Profile:              cfg.Profile,
		Fingerprint:          d.Store.FP,
		ListenAddr:           cfg.ListenAddr,
		Endpoint:             sys.ResolveReachableEndpoint(cfg.ListenAddr),
		StateDir:             d.Store.Root,
		PID:                  os.Getpid(),
		ActivePeers:          len(peers),
		Peers:                peers,
		Draining:             ps.Draining,
		LocalPaused:          ps.LocalPaused,
		CanCancelRunning:     true,
		BatteryPaused:        batteryPaused,
		PauseOnBattery:       cfg.PauseOnBattery,
		KeepAwakeOnAC:        cfg.KeepAwakeOnAC,
		AwakeAssertionActive: ps.AwakeAssertionActive,
		SystemPowerPolicy:    &sysPolicy,
		AllowHostUpdates:     cfg.HostUpdatesAllowed(),
		CanFollowHostRelease: cfg.CanFollowHostRelease(),
		FollowHostRelease:    cfg.FollowsHostRelease(),
		HostReleaseAvailable: d.updater.hostReleaseAvailable(),
		UpdateState:          updateState,
		UpdateError:          updateErr,
		CompanionState:       compState,
		CompanionNote:        compNote,
		Power:                power,
		ActiveJobs:           ps.ActiveJobs,
		QueuedJobs:           ps.QueuedJobs,
		PausedJobs:           ps.PausedJobs,
		WorkerRSSMiB:         ps.WorkerRSSMiB,
		CPUCores:             tel.CPUCores,
		Load1:                tel.Load1,
		Load5:                tel.Load5,
		TotalMemoryMiB:       tel.TotalMemoryMiB,
		FreeMemoryMiB:        tel.FreeMemoryMiB,
		DiskFreeBytes:        tel.DiskFreeBytes,
		MinFreeDiskBytes:     cfg.MinFreeDiskBytes,
		MaxMemoryPercent:     identity.EffectiveCapPercent(cfg.MaxMemoryPercent),
		MaxCPUPercent:        identity.EffectiveCapPercent(cfg.MaxCPUPercent),
		MaxDiskPercent:       identity.EffectiveCapPercent(cfg.MaxDiskPercent),
		ResourceCaps:         &caps,
		Pressure:             ps.Level,
		LadderRung:           ps.LadderRung,
		Governor:             govName,
		Jobs:                 d.Scheduler.LocalJobs(),
		ObservedAt:           now.Unix(),
	}
}

func (d *NodeDaemon) handleLocalStatus(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, d.buildLocalStatus())
}

func (d *NodeDaemon) handleLocalCancelRunning(w http.ResponseWriter, r *http.Request) {
	var req struct {
		JobIDs []string `json:"jobIds"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 65536))
	if decoder.Decode(&req) != nil || decoder.Decode(new(any)) != io.EOF || len(req.JobIDs) == 0 {
		writeJSONError(w, http.StatusBadRequest, "confirmed running job IDs required")
		return
	}
	if err := d.Scheduler.CancelLocalRunning(req.JobIDs); err != nil {
		writeJSONError(w, http.StatusConflict, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, d.buildLocalStatus())
}

func (d *NodeDaemon) handleLocalPause(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Paused bool `json:"paused"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	d.Scheduler.SetLocalPaused(req.Paused)
	action := "local.resume"
	if req.Paused {
		action = "local.pause"
	}
	_, _ = d.Audit.Append(audit.Event{
		Action:   action,
		Decision: "allowed",
		HostID:   "local-companion",
		Tenant:   "local",
	})
	writeJSON(w, http.StatusOK, d.buildLocalStatus())
}

func (d *NodeDaemon) handleLocalPreferences(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name              *string `json:"name,omitempty"`
		PauseOnBattery    *bool   `json:"pauseOnBattery,omitempty"`
		FollowHostRelease *bool   `json:"followHostRelease,omitempty"`
		KeepAwakeOnAC     *bool   `json:"keepAwakeOnAC,omitempty"`
		MaxMemoryPercent  *int    `json:"maxMemoryPercent,omitempty"`
		MaxCPUPercent     *int    `json:"maxCpuPercent,omitempty"`
		MaxDiskPercent    *int    `json:"maxDiskPercent,omitempty"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	var cleanedName string
	if req.Name != nil {
		cleanedName = strings.TrimSpace(*req.Name)
		if n := utf8.RuneCountInString(cleanedName); n == 0 || n > 64 {
			writeJSONError(w, http.StatusBadRequest, "name must be 1 to 64 characters")
			return
		}
		for _, ch := range cleanedName {
			// Cf covers bidi overrides and zero-width characters that could disguise a name.
			if unicode.IsControl(ch) || unicode.Is(unicode.Cf, ch) {
				writeJSONError(w, http.StatusBadRequest, "name must not contain control or invisible formatting characters")
				return
			}
		}
	}
	for _, cap := range []*int{req.MaxMemoryPercent, req.MaxCPUPercent} {
		if cap != nil && !identity.ValidResourceCapPercent(*cap) {
			writeJSONError(w, http.StatusBadRequest, "RAM and CPU caps must be 10 to 100 percent")
			return
		}
	}
	if req.MaxDiskPercent != nil && !identity.ValidDiskCapPercent(*req.MaxDiskPercent) {
		writeJSONError(w, http.StatusBadRequest, "disk cap must be 50 to 100 percent")
		return
	}
	capsChanged := req.MaxMemoryPercent != nil || req.MaxCPUPercent != nil || req.MaxDiskPercent != nil
	if capsChanged || req.Name != nil || req.PauseOnBattery != nil || req.KeepAwakeOnAC != nil || req.FollowHostRelease != nil {
		meta := map[string]string{}
		if err := d.Store.UpdateConfig(func(c *identity.Config) error {
			if req.Name != nil {
				c.Name = cleanedName
				meta["name"] = cleanedName
			}
			if req.PauseOnBattery != nil {
				c.PauseOnBattery = *req.PauseOnBattery
				meta["pauseOnBattery"] = boolString(*req.PauseOnBattery)
			}
			if req.FollowHostRelease != nil {
				c.FollowHostRelease = req.FollowHostRelease
				meta["followHostRelease"] = boolString(*req.FollowHostRelease)
			}
			if req.KeepAwakeOnAC != nil {
				c.KeepAwakeOnAC = *req.KeepAwakeOnAC
				meta["keepAwakeOnAC"] = boolString(*req.KeepAwakeOnAC)
			}
			if req.MaxMemoryPercent != nil {
				c.MaxMemoryPercent = *req.MaxMemoryPercent
				meta["maxMemoryPercent"] = strconv.Itoa(*req.MaxMemoryPercent)
			}
			if req.MaxCPUPercent != nil {
				c.MaxCPUPercent = *req.MaxCPUPercent
				meta["maxCpuPercent"] = strconv.Itoa(*req.MaxCPUPercent)
			}
			if req.MaxDiskPercent != nil {
				c.MaxDiskPercent = *req.MaxDiskPercent
				meta["maxDiskPercent"] = strconv.Itoa(*req.MaxDiskPercent)
			}
			return nil
		}); err != nil {
			writeJSONError(w, http.StatusInternalServerError, err.Error())
			return
		}
		_, _ = d.Audit.Append(audit.Event{
			Action:   "local.preferences",
			Decision: "allowed",
			HostID:   "local-companion",
			Tenant:   "local",
			Metadata: meta,
		})
		if capsChanged {
			// A raised cap can admit queued jobs right away.
			d.Scheduler.Kick()
		}
	}
	writeJSON(w, http.StatusOK, d.buildLocalStatus())
}

func boolString(v bool) string {
	if v {
		return "true"
	}
	return "false"
}
