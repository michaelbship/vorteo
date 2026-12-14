package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/audit"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/sys"
)

func withPeer(ctx context.Context, peer identity.PeerGrant) context.Context {
	return context.WithValue(ctx, ctxKeyPeer{}, peer)
}

func TestDrainAuthorizationAndGovernorStatus(t *testing.T) {
	root := t.TempDir()
	workRoot := filepath.Join(root, "work")
	_ = os.MkdirAll(workRoot, 0700)

	store, err := identity.Init(filepath.Join(root, "state"), identity.Config{
		Name:         "user-worker",
		Profile:      protocol.ProfileScopedUser,
		AuditMode:    protocol.AuditModeBuffered,
		AllowedRoots: []string{workRoot},
		DefaultRoot:  workRoot,
		Governor:     "steward",
	})
	if err != nil {
		t.Fatal(err)
	}

	certA, _, fpA, err := identity.GenerateSelfSignedCert("host-standard")
	if err != nil {
		t.Fatal(err)
	}
	certAdmin, _, fpAdmin, err := identity.GenerateSelfSignedCert("host-admin")
	if err != nil {
		t.Fatal(err)
	}

	standardPeer := identity.PeerGrant{
		HostID:       "host_std",
		Label:        "Standard",
		Fingerprint:  fpA,
		CertPEM:      string(certA),
		Tenant:       "aubrey",
		AllowedRoots: []string{workRoot},
		Capabilities: []protocol.Capability{protocol.CapExec, protocol.CapFSRead, protocol.CapFSWrite, protocol.CapTransfer, protocol.CapTelemetry},
	}
	adminPeer := identity.PeerGrant{
		HostID:       "host_admin",
		Label:        "Admin",
		Fingerprint:  fpAdmin,
		CertPEM:      string(certAdmin),
		Tenant:       "aubrey",
		AllowedRoots: []string{workRoot},
		Capabilities: []protocol.Capability{protocol.CapExec, protocol.CapFSRead, protocol.CapDrain},
	}
	for _, p := range []identity.PeerGrant{standardPeer, adminPeer} {
		if err := store.AddOrUpdatePeer(p); err != nil {
			t.Fatal(err)
		}
	}

	d, err := New(store)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()

	if _, err := d.Audit.Append(audit.Event{
		Action:         "exec.submit",
		Decision:       "allowed",
		HostID:         "host_std",
		Tenant:         "aubrey",
		CommandSummary: "echo ok",
		Path:           workRoot,
	}); err != nil {
		t.Fatal(err)
	}

	doReq := func(peer identity.PeerGrant, method, target string, body []byte) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, target, bytes.NewReader(body))
		req = req.WithContext(withPeer(req.Context(), peer))
		rec := httptest.NewRecorder()
		d.Handler().ServeHTTP(rec, req)
		return rec
	}

	// 1. Linked peer sees signed audit trail and configured governor in /v1/status.
	recAudit := doReq(standardPeer, http.MethodGet, "/v1/audit/events?after=0&limit=50", nil)
	if recAudit.Code != http.StatusOK || !strings.Contains(recAudit.Body.String(), "echo ok") {
		t.Fatalf("expected audit events, got %d: %s", recAudit.Code, recAudit.Body.String())
	}
	recStatus := doReq(standardPeer, http.MethodGet, "/v1/status", nil)
	if recStatus.Code != http.StatusOK {
		t.Fatalf("status HTTP %d", recStatus.Code)
	}
	var info protocol.NodeInfo
	if err := json.Unmarshal(recStatus.Body.Bytes(), &info); err != nil {
		t.Fatal(err)
	}
	if info.Telemetry.Governor != "steward" {
		t.Fatalf("expected Telemetry.Governor=steward, got %q", info.Telemetry.Governor)
	}

	// 2. Peer without CapDrain is refused on POST /v1/drain.
	drainBody := []byte(`{"draining":true}`)
	recDrainDenied := doReq(standardPeer, http.MethodPost, "/v1/drain", drainBody)
	if recDrainDenied.Code != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden for peer without CapDrain, got %d: %s", recDrainDenied.Code, recDrainDenied.Body.String())
	}
	if d.Scheduler.PressureStatus().Draining {
		t.Fatal("worker should NOT be draining after forbidden peer request")
	}

	// 3. Peer with CapDrain can drain the Worker.
	recDrainOK := doReq(adminPeer, http.MethodPost, "/v1/drain", drainBody)
	if recDrainOK.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for authorized drain, got %d: %s", recDrainOK.Code, recDrainOK.Body.String())
	}
	if !d.Scheduler.PressureStatus().Draining {
		t.Fatal("expected worker to enter draining state after authorized request")
	}
}

func TestHTTP507OnTenantStorageQuotaForFSAndTransfer(t *testing.T) {
	root := t.TempDir()
	work := filepath.Join(root, "work")
	_ = os.MkdirAll(work, 0700)

	store, err := identity.Init(filepath.Join(root, "state"), identity.Config{
		Name:        "quota-worker",
		Profile:     protocol.ProfileFullUser,
		DefaultRoot: work,
	})
	if err != nil {
		t.Fatal(err)
	}
	cert, _, fp, err := identity.GenerateSelfSignedCert("host-q")
	if err != nil {
		t.Fatal(err)
	}
	peer := identity.PeerGrant{
		HostID:          "host_q",
		Label:           "HostQ",
		Fingerprint:     fp,
		CertPEM:         string(cert),
		Tenant:          "qtenant",
		AllowedRoots:    []string{work},
		DefaultRoot:     work,
		Capabilities:    []protocol.Capability{protocol.CapExec, protocol.CapFSRead, protocol.CapFSWrite, protocol.CapTransfer, protocol.CapTelemetry, protocol.CapDrain},
		MaxStorageBytes: 1024, // 1 KiB quota
	}
	if err := store.AddOrUpdatePeer(peer); err != nil {
		t.Fatal(err)
	}
	d, err := New(store)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()

	doReq := func(method, target string, payload any) *httptest.ResponseRecorder {
		raw, _ := json.Marshal(payload)
		req := httptest.NewRequest(method, target, bytes.NewReader(raw))
		req = req.WithContext(withPeer(req.Context(), peer))
		rec := httptest.NewRecorder()
		d.Handler().ServeHTTP(rec, req)
		return rec
	}

	// FS write exceeding 1 KiB quota returns HTTP 507.
	recFS := doReq(http.MethodPost, "/v1/fs", protocol.FSRequest{
		Action:  "write",
		Path:    filepath.Join(work, "big.txt"),
		Content: strings.Repeat("A", 2048),
	})
	if recFS.Code != http.StatusInsufficientStorage {
		t.Fatalf("expected HTTP 507 for over-quota fs write, got %d: %s", recFS.Code, recFS.Body.String())
	}

	// Transfer push init exceeding 1 KiB quota returns HTTP 507.
	recXfer := doReq(http.MethodPost, "/v1/transfer/init", protocol.TransferInitRequest{
		Direction:      "push",
		Path:           filepath.Join(work, "big.bin"),
		TotalBytes:     2048,
		ExpectedSHA256: strings.Repeat("a", 64),
	})
	if recXfer.Code != http.StatusInsufficientStorage {
		t.Fatalf("expected HTTP 507 for over-quota transfer push, got %d: %s", recXfer.Code, recXfer.Body.String())
	}

	// GET /v1/status reports DiskQuotaBytes and QueueStats.
	recStatus := doReq(http.MethodGet, "/v1/status", nil)
	if recStatus.Code != http.StatusOK {
		t.Fatalf("status HTTP %d", recStatus.Code)
	}
	var info protocol.NodeInfo
	if err := json.Unmarshal(recStatus.Body.Bytes(), &info); err != nil {
		t.Fatal(err)
	}
	if info.FairShare == nil || info.FairShare.DiskQuotaBytes != 1024 {
		t.Fatalf("expected FairShare.DiskQuotaBytes=1024, got %+v", info.FairShare)
	}
	if info.QueueStats == nil {
		t.Fatal("expected QueueStats in /v1/status response")
	}
}

func TestRenderServiceUnitIncludesHeadlessEnvFields(t *testing.T) {
	unit, err := sys.RenderServiceUnit(sys.ServiceSpec{
		BinaryPath: "/usr/local/bin/vorteo-worker",
		StateDir:   "/Users/alice/.vorteo-node",
		User:       "alice",
		Group:      "staff",
		HomeDir:    "/Users/alice",
		TmpDir:     "/Volumes/steward-users/alice/.tmp",
		SystemWide: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"alice", "staff", "/Users/alice", "/Volumes/steward-users/alice/.tmp"} {
		if !strings.Contains(unit, want) {
			t.Fatalf("expected service unit to contain %q, got:\n%s", want, unit)
		}
	}
}
