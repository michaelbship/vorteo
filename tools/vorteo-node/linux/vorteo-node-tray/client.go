package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

type PowerStatus struct {
	HasBattery     bool `json:"hasBattery"`
	OnBattery      bool `json:"onBattery"`
	BatteryPercent int  `json:"batteryPercent"`
}

// LocalPeerSummary is optional: daemons that predate the Host connection fields omit `peers`.
type LocalPeerSummary struct {
	HostID         string `json:"hostId"`
	Label          string `json:"label"`
	Connected      bool   `json:"connected"`
	LastSeenAt     int64  `json:"lastSeenAt"`
	LastSeenAgoSec int64  `json:"lastSeenAgoSec"`
}

// ResourceCaps mirrors the Node's estimate of what the percentage caps allow.
type ResourceCaps struct {
	MemoryCapMiB     int64   `json:"memoryCapMiB"`
	MemoryUsedMiB    int64   `json:"memoryUsedMiB"`
	CPUCapCores      float64 `json:"cpuCapCores"`
	CPUUsedCores     float64 `json:"cpuUsedCores"`
	CPUThrottledJobs int     `json:"cpuThrottledJobs"`
	DiskTotalBytes   int64   `json:"diskTotalBytes"`
	DiskCapBytes     int64   `json:"diskCapBytes"`
}

type LocalJobSummary struct {
	JobID      string  `json:"jobId"`
	Title      string  `json:"title,omitempty"`
	Command    string  `json:"command"`
	State      string  `json:"state"`
	HostID     string  `json:"hostId"`
	Priority   string  `json:"priority"`
	RSSMiB     int64   `json:"rssMiB"`
	CPUTimeSec float64 `json:"cpuTimeSec"`
	StartedAt  int64   `json:"startedAt"`
	CreatedAt  int64   `json:"createdAt"`
}

type LocalStatusResponse struct {
	CanCancelRunning     bool               `json:"canCancelRunning"`
	Jobs                 []LocalJobSummary  `json:"jobs"`
	KeepAwakeOnAC        *bool              `json:"keepAwakeOnAC,omitempty"`
	OK                   bool               `json:"ok"`
	NodeID               string             `json:"nodeId"`
	Name                 string             `json:"name"`
	Version              string             `json:"version"`
	Profile              string             `json:"profile"`
	Fingerprint          string             `json:"fingerprint"`
	ListenAddr           string             `json:"listenAddr"`
	Endpoint             string             `json:"endpoint,omitempty"`
	StateDir             string             `json:"stateDir"`
	PID                  int                `json:"pid"`
	ActivePeers          int                `json:"activePeers"`
	Peers                []LocalPeerSummary `json:"peers,omitempty"`
	Draining             bool               `json:"draining"`
	LocalPaused          bool               `json:"localPaused"`
	BatteryPaused        bool               `json:"batteryPaused"`
	PauseOnBattery       bool               `json:"pauseOnBattery"`
	CanFollowHostRelease bool               `json:"canFollowHostRelease"`
	FollowHostRelease    *bool              `json:"followHostRelease,omitempty"`
	HostReleaseAvailable string             `json:"hostReleaseAvailable,omitempty"`
	UpdateState          string             `json:"updateState,omitempty"`
	UpdateError          string             `json:"updateError,omitempty"`
	Power                PowerStatus        `json:"power"`
	ActiveJobs           int                `json:"activeJobs"`
	QueuedJobs           int                `json:"queuedJobs"`
	PausedJobs           int                `json:"pausedJobs"`
	WorkerRSSMiB         int64              `json:"workerRssMiB"`
	CPUCores             int                `json:"cpuCores"`
	Load1                float64            `json:"load1"`
	Load5                float64            `json:"load5"`
	TotalMemoryMiB       int64              `json:"totalMemoryMiB"`
	FreeMemoryMiB        int64              `json:"freeMemoryMiB"`
	DiskFreeBytes        int64              `json:"diskFreeBytes"`
	MinFreeDiskBytes     int64              `json:"minFreeDiskBytes"`
	MaxMemoryPercent     int                `json:"maxMemoryPercent,omitempty"`
	MaxCPUPercent        int                `json:"maxCpuPercent,omitempty"`
	MaxDiskPercent       int                `json:"maxDiskPercent,omitempty"`
	ResourceCaps         *ResourceCaps      `json:"resourceCaps,omitempty"` // nil on Nodes older than the caps
	Pressure             string             `json:"pressure"`
	LadderRung           int                `json:"ladderRung"`
	Governor             string             `json:"governor"`
	ObservedAt           int64              `json:"observedAt"`
}

// Hostname returns the node's reachable hostname without a port, or "" when the daemon only
// reports a wildcard or loopback listen address.
func (s *LocalStatusResponse) Hostname() string {
	if s == nil {
		return ""
	}
	for _, candidate := range []string{s.Endpoint, s.ListenAddr} {
		host := candidate
		if h, _, err := net.SplitHostPort(candidate); err == nil {
			host = h
		}
		switch host {
		case "", "0.0.0.0", "::", "localhost", "127.0.0.1", "::1", "none":
			continue
		}
		return host
	}
	return ""
}

// LocalControlClient communicates with the local vorteo-node Unix domain control socket.
type LocalControlClient struct {
	socketPath string
	httpClient *http.Client
}

func DefaultStateDir() string {
	if env := os.Getenv("VORTEO_NODE_STATE"); env != "" {
		return env
	}
	if env := os.Getenv("VORTEO_WORKER_STATE"); env != "" {
		return env
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ".vorteo-node"
	}
	return filepath.Join(home, ".vorteo-node")
}

func NewLocalControlClient(stateDir string) *LocalControlClient {
	sock := filepath.Join(stateDir, "control.sock")
	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", sock)
		},
	}
	return &LocalControlClient{
		socketPath: sock,
		httpClient: &http.Client{
			Transport: transport,
			Timeout:   3 * time.Second,
		},
	}
}

func (c *LocalControlClient) Status(ctx context.Context) (*LocalStatusResponse, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://unix/local/status", nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("local status HTTP %d: %s", resp.StatusCode, bytes.TrimSpace(body))
	}
	var out LocalStatusResponse
	if err := json.Unmarshal(body, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *LocalControlClient) post(ctx context.Context, path string, payload any) error {
	var body io.Reader
	if payload != nil {
		raw, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://unix"+path, body)
	if err != nil {
		return err
	}
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("%s HTTP %d: %s", path, resp.StatusCode, bytes.TrimSpace(raw))
	}
	return nil
}

// SetPaused sets or clears the local owner pause through the daemon's single pause endpoint
// (`POST /local/pause {"paused": bool}`).
func (c *LocalControlClient) SetPaused(ctx context.Context, paused bool) error {
	return c.post(ctx, "/local/pause", map[string]bool{"paused": paused})
}

func (c *LocalControlClient) SetFollowHostRelease(ctx context.Context, enabled bool) error {
	return c.post(ctx, "/local/preferences", map[string]bool{"followHostRelease": enabled})
}

func (c *LocalControlClient) SetKeepAwake(ctx context.Context, enabled bool) error {
	return c.post(ctx, "/local/preferences", map[string]bool{"keepAwakeOnAC": enabled})
}

// SetResourceCap sets maxMemoryPercent, maxCpuPercent or maxDiskPercent.
func (c *LocalControlClient) SetResourceCap(ctx context.Context, key string, percent int) error {
	return c.post(ctx, "/local/preferences", map[string]int{key: percent})
}

func (c *LocalControlClient) Rename(ctx context.Context, name string) error {
	return c.post(ctx, "/local/preferences", map[string]string{"name": name})
}

func (c *LocalControlClient) SetPauseOnBattery(ctx context.Context, enabled bool) error {
	return c.post(ctx, "/local/preferences", map[string]bool{"pauseOnBattery": enabled})
}
