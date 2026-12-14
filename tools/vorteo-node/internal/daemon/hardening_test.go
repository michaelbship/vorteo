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

func TestMultiTenantAuditScopingAndDrainAuthorization(t *testing.T) {
	root := t.TempDir()
	aliceRoot := filepath.Join(root, "alice")
	bobRoot := filepath.Join(root, "bob")
	_ = os.MkdirAll(aliceRoot, 0700)
	_ = os.MkdirAll(bobRoot, 0700)

	store, err := identity.Init(filepath.Join(root, "state"), identity.Config{
		Name:      "shared-worker",
		Profile:   protocol.ProfileMultiTenantSystem,
		AuditMode: protocol.AuditModeBuffered,
	})
	if err != nil {
		t.Fatal(err)
	}

	certA, _, fpA, err := identity.GenerateSelfSignedCert("host-alice")
	if err != nil {
		t.Fatal(err)
	}
	certB, _, fpB, err := identity.GenerateSelfSignedCert("host-bob")
	if err != nil {
		t.Fatal(err)
	}
	certAdmin, _, fpAdmin, err := identity.GenerateSelfSignedCert("host-admin")
	if err != nil {
		t.Fatal(err)
	}

	// Note: use current user's name only for profile.Resolve check (non-root in test).
	osUser := os.Getenv("USER")
	if osUser == "" || osUser == "root" {
		t.Skip("requires non-root USER env for multi-tenant profile test")
	}

	alicePeer := identity.PeerGrant{
		HostID:       "host_alice",
		Label:        "Alice",
		Fingerprint:  fpA,
		CertPEM:      string(certA),
		Tenant:       "alice",
		OSUser:       osUser,
		AllowedRoots: []string{aliceRoot},
		Capabilities: []protocol.Capability{protocol.CapExec, protocol.CapFSRead, protocol.CapFSWrite, protocol.CapTransfer, protocol.CapTelemetry},
	}
	bobPeer := identity.PeerGrant{
		HostID:       "host_bob",
		Label:        "Bob",
		Fingerprint:  fpB,
		CertPEM:      string(certB),
		Tenant:       "bob",
		OSUser:       osUser,
		AllowedRoots: []string{bobRoot},
		Capabilities: []protocol.Capability{protocol.CapExec, protocol.CapFSRead, protocol.CapFSWrite, protocol.CapTransfer, protocol.CapTelemetry},
	}
	adminPeer := identity.PeerGrant{
		HostID:       "host_admin",
		Label:        "Admin",
		Fingerprint:  fpAdmin,
		CertPEM:      string(certAdmin),
		Tenant:       "admin",
		OSUser:       osUser,
		AllowedRoots: []string{aliceRoot},
		Capabilities: []protocol.Capability{protocol.CapExec, protocol.CapFSRead, protocol.CapDrain, protocol.CapAuditAll},
	}
	for _, p := range []identity.PeerGrant{alicePeer, bobPeer, adminPeer} {
		if err := store.AddOrUpdatePeer(p); err != nil {
			t.Fatal(err)
		}
	}

	d, err := New(store)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()

	// Seed audit events for both alice and bob.
	if _, err := d.Audit.Append(audit.Event{
		Action:         "exec.submit",
		Decision:       "allowed",
		HostID:         "host_alice",
		Tenant:         "alice",
		CommandSummary: "echo alice-secret",
		Path:           aliceRoot,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Audit.Append(audit.Event{
		Action:         "exec.submit",
		Decision:       "allowed",
		HostID:         "host_bob",
		Tenant:         "bob",
		CommandSummary: "echo bob-secret",
		Path:           bobRoot,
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

	// 1. Alice calling GET /v1/audit/events must ONLY see alice's events (never bob-secret).
	recAlice := doReq(alicePeer, http.MethodGet, "/v1/audit/events?after=0&limit=50", nil)
	if recAlice.Code != http.StatusOK {
		t.Fatalf("alice audit status = %d: %s", recAlice.Code, recAlice.Body.String())
	}
	if strings.Contains(recAlice.Body.String(), "bob-secret") {
		t.Fatalf("cross-tenant audit leak: alice received bob's audit record: %s", recAlice.Body.String())
	}
	if !strings.Contains(recAlice.Body.String(), "alice-secret") {
		t.Fatalf("expected alice's own audit record, got: %s", recAlice.Body.String())
	}

	// 2. Admin with CapAuditAll sees both records.
	recAdmin := doReq(adminPeer, http.MethodGet, "/v1/audit/events?after=0&limit=50", nil)
	if recAdmin.Code != http.StatusOK {
		t.Fatalf("admin audit status = %d", recAdmin.Code)
	}
	if !strings.Contains(recAdmin.Body.String(), "alice-secret") || !strings.Contains(recAdmin.Body.String(), "bob-secret") {
		t.Fatalf("expected admin with CapAuditAll to see all events, got: %s", recAdmin.Body.String())
	}

	// 3. Ordinary tenant Alice MUST NOT be allowed to drain a shared multi-tenant Worker.
	drainBody := []byte(`{"draining":true}`)
	recDrainAlice := doReq(alicePeer, http.MethodPost, "/v1/drain", drainBody)
	if recDrainAlice.Code != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden for non-admin drain, got %d: %s", recDrainAlice.Code, recDrainAlice.Body.String())
	}
	if d.Scheduler.PressureStatus().Draining {
		t.Fatal("worker should NOT be draining after forbidden peer request")
	}

	// 4. Admin with CapDrain CAN drain the Worker.
	recDrainAdmin := doReq(adminPeer, http.MethodPost, "/v1/drain", drainBody)
	if recDrainAdmin.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for admin drain, got %d: %s", recDrainAdmin.Code, recDrainAdmin.Body.String())
	}
	if !d.Scheduler.PressureStatus().Draining {
		t.Fatal("expected worker to enter draining state after admin request")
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
