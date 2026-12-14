package daemon_test

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/audit"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/daemon"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/ledger"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/profile"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/sched"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/sys"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/updater"
)

func setupTestHostCert(t *testing.T, name string) (tls.Certificate, []byte, string) {
	t.Helper()
	certPEM, keyPEM, fp, err := identity.GenerateSelfSignedCert(name)
	if err != nil {
		t.Fatalf("GenerateSelfSignedCert: %v", err)
	}
	tlsCert, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		t.Fatalf("X509KeyPair: %v", err)
	}
	return tlsCert, certPEM, fp
}

func startTestNode(t *testing.T, prof protocol.ExecutionProfile, mode protocol.AuditMode, allowedRoots []string) (*daemon.NodeDaemon, *identity.Store, string, func()) {
	t.Helper()
	stateDir := filepath.Join(t.TempDir(), "state")
	store, err := identity.Init(stateDir, identity.Config{
		Name:         "test-node",
		Profile:      prof,
		AuditMode:    mode,
		ListenAddr:   "127.0.0.1:0",
		AllowedRoots: allowedRoots,
	})
	if err != nil {
		t.Fatalf("identity.Init: %v", err)
	}
	d, err := daemon.New(store)
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	ln, err := tls.Listen("tcp", "127.0.0.1:0", store.ServerTLSConfig())
	if err != nil {
		t.Fatalf("tls.Listen: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	d.Scheduler.Start(ctx)
	go func() { _ = d.ServeListener(ctx, ln) }()
	cleanup := func() {
		cancel()
		ln.Close()
		d.Close()
	}
	return d, store, ln.Addr().String(), cleanup
}

func hostHTTPClient(hostCert tls.Certificate, nodeFP string) *http.Client {
	return &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{
				MinVersion:         tls.VersionTLS13,
				Certificates:       []tls.Certificate{hostCert},
				InsecureSkipVerify: true,
				VerifyPeerCertificate: func(rawCerts [][]byte, _ [][]*x509.Certificate) error {
					if len(rawCerts) == 0 || identity.FingerprintDER(rawCerts[0]) != nodeFP {
						return errors.New("unexpected node fingerprint")
					}
					return nil
				},
			},
		},
		Timeout: 15 * time.Second,
	}
}

func TestPairingMTLSRevocationAndProfiles(t *testing.T) {
	workDir := filepath.Join(t.TempDir(), "allowed")
	outsideDir := filepath.Join(t.TempDir(), "outside")
	if err := os.MkdirAll(workDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(outsideDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outsideDir, "secret.txt"), []byte("top-secret"), 0600); err != nil {
		t.Fatal(err)
	}
	// Symlink inside workDir pointing outside must be rejected.
	if err := os.Symlink(filepath.Join(outsideDir, "secret.txt"), filepath.Join(workDir, "escape.txt")); err != nil {
		t.Fatal(err)
	}

	d, store, addr, cleanup := startTestNode(t, protocol.ProfileScopedUser, protocol.AuditModeBuffered, []string{workDir})
	defer cleanup()

	hostCert, hostPEM, hostFP := setupTestHostCert(t, "M5-Lab")
	// Verify pairing token round-trip.
	tokStr, err := protocol.EncodePairingToken(protocol.PairingToken{
		HostID:          "srv_m5lab",
		HostLabel:       "M5 Lab",
		HostFingerprint: hostFP,
		HostCertPEM:     string(hostPEM),
		Nonce:           "abc123",
		ExpiresAt:       time.Now().Add(10 * time.Minute).Unix(),
		Direction:       "inbound",
	})
	if err != nil {
		t.Fatalf("EncodePairingToken: %v", err)
	}
	decoded, err := protocol.DecodePairingToken(tokStr, time.Now())
	if err != nil || decoded.HostID != "srv_m5lab" {
		t.Fatalf("DecodePairingToken failed: %v", err)
	}

	// Unlinked client must be rejected at TLS handshake.
	client := hostHTTPClient(hostCert, store.FP)
	if _, err := client.Get("https://" + addr + "/v1/status"); err == nil {
		t.Fatal("expected unlinked host to be rejected")
	}

	// Link host peer.
	if err := store.AddOrUpdatePeer(identity.PeerGrant{
		HostID:       decoded.HostID,
		Label:        decoded.HostLabel,
		Fingerprint:  decoded.HostFingerprint,
		CertPEM:      decoded.HostCertPEM,
		Direction:    "inbound",
		Tenant:       "aubrey",
		AllowedRoots: []string{workDir},
		Capabilities: []protocol.Capability{protocol.CapExec, protocol.CapFSRead, protocol.CapFSWrite, protocol.CapTransfer, protocol.CapTelemetry},
	}); err != nil {
		t.Fatalf("AddOrUpdatePeer: %v", err)
	}

	// Linked host succeeds on /v1/status.
	resp, err := client.Get("https://" + addr + "/v1/status")
	if err != nil {
		t.Fatalf("GET /v1/status: %v", err)
	}
	var info protocol.NodeInfo
	if err := json.NewDecoder(resp.Body).Decode(&info); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if info.Profile != protocol.ProfileScopedUser || info.WireVersion != protocol.WireVersion {
		t.Fatalf("unexpected NodeInfo: %+v", info)
	}

	// Scoped-user FS operations: write + read + edit + search inside jail work; escape fails.
	doFS := func(req protocol.FSRequest) (*http.Response, protocol.FSResponse) {
		b, _ := json.Marshal(req)
		r, err := client.Post("https://"+addr+"/v1/fs", "application/json", bytes.NewReader(b))
		if err != nil {
			t.Fatalf("POST /v1/fs: %v", err)
		}
		var out protocol.FSResponse
		_ = json.NewDecoder(r.Body).Decode(&out)
		r.Body.Close()
		return r, out
	}

	r, _ := doFS(protocol.FSRequest{Action: "write", Path: filepath.Join(workDir, "hello.txt"), Content: "line1\nhello world\nline3\n"})
	if r.StatusCode != 200 {
		t.Fatalf("write failed: HTTP %d", r.StatusCode)
	}
	r, edited := doFS(protocol.FSRequest{Action: "edit", Path: filepath.Join(workDir, "hello.txt"), OldText: "world", NewText: "vorteo"})
	if r.StatusCode != 200 || edited.SHA256 == "" {
		t.Fatalf("edit failed: HTTP %d", r.StatusCode)
	}
	r, found := doFS(protocol.FSRequest{Action: "search", Path: workDir, Query: "vorteo"})
	if r.StatusCode != 200 || len(found.Matches) != 1 || found.Matches[0].Line != 2 {
		t.Fatalf("search unexpected: HTTP %d %+v", r.StatusCode, found)
	}
	// Path traversal and symlink escape must both be denied!
	r, _ = doFS(protocol.FSRequest{Action: "read", Path: filepath.Join(outsideDir, "secret.txt")})
	if r.StatusCode == 200 {
		t.Fatal("expected outsideDir read to be denied")
	}
	r, _ = doFS(protocol.FSRequest{Action: "read", Path: filepath.Join(workDir, "escape.txt")})
	if r.StatusCode == 200 {
		t.Fatal("expected symlink escape read to be denied")
	}

	// Scoped-user MUST refuse remote exec (HTTP 403) because child processes cannot be OS-jailed without a dedicated OS user.
	execBody, _ := json.Marshal(protocol.ExecStartRequest{
		Command: "echo 'should-be-denied'",
		Cwd:     workDir,
	})
	erDenied, err := client.Post("https://"+addr+"/v1/exec/start", "application/json", bytes.NewReader(execBody))
	if err != nil {
		t.Fatalf("exec start request error: %v", err)
	}
	erDenied.Body.Close()
	if erDenied.StatusCode != http.StatusForbidden {
		t.Fatalf("expected scoped-user exec to return 403 Forbidden, got HTTP %d", erDenied.StatusCode)
	}

	// Verify signed audit chain on disk matches checkpoint (including denied exec & fs escapes).
	last, err := audit.VerifyFiles(store.Path("node.crt"), store.Path("audit", "events.jsonl"), store.Path("audit", "head.json"))
	if err != nil || last.Record.Sequence < 4 {
		t.Fatalf("audit verify failed: seq=%d err=%v", last.Record.Sequence, err)
	}

	// Full-user node allows remote exec + bounded wait.
	_, fullStore, fullAddr, fullCleanup := startTestNode(t, protocol.ProfileFullUser, protocol.AuditModeBuffered, []string{workDir})
	defer fullCleanup()
	if err := fullStore.AddOrUpdatePeer(identity.PeerGrant{
		HostID:       decoded.HostID,
		Label:        decoded.HostLabel,
		Fingerprint:  decoded.HostFingerprint,
		CertPEM:      decoded.HostCertPEM,
		Direction:    "inbound",
		Tenant:       "aubrey",
		AllowedRoots: []string{workDir},
		Capabilities: []protocol.Capability{protocol.CapExec, protocol.CapFSRead, protocol.CapFSWrite, protocol.CapTransfer, protocol.CapTelemetry},
	}); err != nil {
		t.Fatalf("fullStore AddOrUpdatePeer: %v", err)
	}
	fullClient := hostHTTPClient(hostCert, fullStore.FP)
	fullExecBody, _ := json.Marshal(protocol.ExecStartRequest{
		Command: "echo 'mira-render-ok' && pwd",
		Cwd:     workDir,
	})
	er, err := fullClient.Post("https://"+fullAddr+"/v1/exec/start", "application/json", bytes.NewReader(fullExecBody))
	if err != nil || er.StatusCode != 200 {
		t.Fatalf("full-user exec start failed: %v", err)
	}
	var snap protocol.JobSnapshot
	_ = json.NewDecoder(er.Body).Decode(&snap)
	er.Body.Close()

	waitBody, _ := json.Marshal(protocol.ExecWaitRequest{JobID: snap.JobID, TimeoutSec: 10})
	var waitResp protocol.ExecWaitResponse
	for i := 0; i < 10; i++ {
		wr, err := fullClient.Post("https://"+fullAddr+"/v1/exec/wait", "application/json", bytes.NewReader(waitBody))
		if err != nil {
			t.Fatal(err)
		}
		_ = json.NewDecoder(wr.Body).Decode(&waitResp)
		wr.Body.Close()
		if waitResp.Job.State == protocol.JobSucceeded {
			break
		}
		waitBody, _ = json.Marshal(protocol.ExecWaitRequest{JobID: snap.JobID, LogOffset: waitResp.NextLogOffset, TimeoutSec: 5})
	}
	if waitResp.Job.State != protocol.JobSucceeded {
		t.Fatalf("expected job succeeded, got %+v", waitResp.Job)
	}

	// Revoke peer immediately and verify active connection is rejected.
	if _, err := store.RevokePeer("srv_m5lab"); err != nil {
		t.Fatal(err)
	}
	client.CloseIdleConnections()
	if _, err := client.Get("https://" + addr + "/v1/status"); err == nil {
		t.Fatal("expected revoked peer to be rejected")
	}
	_ = d
}

func TestMultiTenantProfileValidation(t *testing.T) {
	cfg := identity.Config{Profile: protocol.ProfileMultiTenantSystem}
	// Missing osUser rejected.
	if _, err := profile.Resolve(cfg, identity.PeerGrant{HostID: "h1", AllowedRoots: []string{"/tmp/a"}}); err == nil {
		t.Fatal("expected missing osUser error")
	}
	// Root osUser rejected.
	if _, err := profile.Resolve(cfg, identity.PeerGrant{HostID: "h1", OSUser: "root", AllowedRoots: []string{"/tmp/a"}}); err == nil {
		t.Fatal("expected root osUser error")
	}
	// Valid tenant accepted.
	ctx, err := profile.Resolve(cfg, identity.PeerGrant{HostID: "h1", OSUser: "aubrey", AllowedRoots: []string{"/tmp/vorteo-aubrey"}})
	if err != nil || ctx.OSUser != "aubrey" {
		t.Fatalf("expected valid multi-tenant context, got %+v err=%v", ctx, err)
	}
}

func TestResumableChunkedTransferAndIdentityGuard(t *testing.T) {
	workDir := filepath.Join(t.TempDir(), "xfer")
	_ = os.MkdirAll(workDir, 0700)
	_, store, addr, cleanup := startTestNode(t, protocol.ProfileScopedUser, protocol.AuditModeBuffered, []string{workDir})
	defer cleanup()

	hostCert, hostPEM, hostFP := setupTestHostCert(t, "M5-Xfer")
	_ = store.AddOrUpdatePeer(identity.PeerGrant{
		HostID:       "srv_m5",
		Fingerprint:  hostFP,
		CertPEM:      string(hostPEM),
		Tenant:       "aubrey",
		AllowedRoots: []string{workDir},
		Capabilities: []protocol.Capability{protocol.CapTransfer},
	})
	client := hostHTTPClient(hostCert, store.FP)

	// Build a 5 MiB payload (> 1 chunk of 4 MiB) to test multi-chunk resume.
	payload := bytes.Repeat([]byte("MIRA-4K-PRORES-FRAME-DATA-0123456789"), 150000)
	sum := sha256.Sum256(payload)
	expectedDigest := hex.EncodeToString(sum[:])
	destPath := filepath.Join(workDir, "master.mov")

	initReq, _ := json.Marshal(protocol.TransferInitRequest{
		TransferID:     "xfer_resumable_1",
		Direction:      "push",
		Path:           destPath,
		TotalBytes:     int64(len(payload)),
		ExpectedSHA256: expectedDigest,
	})
	r, err := client.Post("https://"+addr+"/v1/transfer/init", "application/json", bytes.NewReader(initReq))
	if err != nil || r.StatusCode != 200 {
		t.Fatalf("transfer init failed: %v", err)
	}
	r.Body.Close()

	// Upload first 2 MiB, simulate disconnect by re-calling init with same transferId.
	split := int64(2 << 20)
	req1, _ := http.NewRequest(http.MethodPut, fmt.Sprintf("https://%s/v1/transfer/xfer_resumable_1/chunk?offset=0", addr), bytes.NewReader(payload[:split]))
	r1, err := client.Do(req1)
	if err != nil || r1.StatusCode != 200 {
		t.Fatalf("chunk 1 failed: %v", err)
	}
	r1.Body.Close()

	// Resume query reports exact ReceivedBytes == split.
	rResume, err := client.Post("https://"+addr+"/v1/transfer/init", "application/json", bytes.NewReader(initReq))
	if err != nil {
		t.Fatal(err)
	}
	var st protocol.TransferStatus
	_ = json.NewDecoder(rResume.Body).Decode(&st)
	rResume.Body.Close()
	if st.ReceivedBytes != split {
		t.Fatalf("expected resumed offset %d, got %d", split, st.ReceivedBytes)
	}

	// Upload remaining bytes in <=4 MiB chunk and complete.
	for off := split; off < int64(len(payload)); {
		end := min(off+protocol.DefaultChunkBytes, int64(len(payload)))
		reqN, _ := http.NewRequest(http.MethodPut, fmt.Sprintf("https://%s/v1/transfer/xfer_resumable_1/chunk?offset=%d", addr, off), bytes.NewReader(payload[off:end]))
		rn, err := client.Do(reqN)
		if err != nil || rn.StatusCode != 200 {
			t.Fatalf("chunk at %d failed: %v", off, err)
		}
		rn.Body.Close()
		off = end
	}
	rComp, err := client.Post("https://"+addr+"/v1/transfer/xfer_resumable_1/complete", "application/json", nil)
	if err != nil || rComp.StatusCode != 200 {
		t.Fatalf("complete failed: %v", err)
	}
	var compSt protocol.TransferStatus
	_ = json.NewDecoder(rComp.Body).Decode(&compSt)
	rComp.Body.Close()
	if compSt.State != "completed" || compSt.SHA256 != expectedDigest {
		t.Fatalf("unexpected complete status: %+v", compSt)
	}

	// Pull back and verify byte-for-byte match.
	pullInit, _ := json.Marshal(protocol.TransferInitRequest{Direction: "pull", Path: destPath})
	rp, err := client.Post("https://"+addr+"/v1/transfer/init", "application/json", bytes.NewReader(pullInit))
	if err != nil || rp.StatusCode != 200 {
		t.Fatalf("pull init failed: %v", err)
	}
	var pullSt protocol.TransferStatus
	_ = json.NewDecoder(rp.Body).Decode(&pullSt)
	rp.Body.Close()
	if pullSt.SHA256 != expectedDigest || pullSt.TotalBytes != int64(len(payload)) {
		t.Fatalf("unexpected pull status: %+v", pullSt)
	}
	var got bytes.Buffer
	for off := int64(0); off < pullSt.TotalBytes; off += protocol.DefaultChunkBytes {
		rc, err := client.Get(fmt.Sprintf("https://%s/v1/transfer/%s/chunk?offset=%d&length=%d", addr, pullSt.TransferID, off, protocol.DefaultChunkBytes))
		if err != nil || rc.StatusCode != 200 {
			t.Fatalf("pull chunk failed: %v", err)
		}
		_, _ = io.Copy(&got, rc.Body)
		rc.Body.Close()
	}
	if !bytes.Equal(got.Bytes(), payload) {
		t.Fatal("pulled bytes differed from original payload")
	}

	// Invalid pull offset must return HTTP 400 JSON (NOT 200 OK with corrupted binary body).
	badChunkResp, err := client.Get(fmt.Sprintf("https://%s/v1/transfer/%s/chunk?offset=%d&length=10", addr, pullSt.TransferID, pullSt.TotalBytes+9999))
	if err != nil {
		t.Fatal(err)
	}
	badChunkResp.Body.Close()
	if badChunkResp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected HTTP 400 on out-of-range pull chunk, got %d", badChunkResp.StatusCode)
	}
}

func TestLedgerHalfLifeAndPressureLadder(t *testing.T) {
	led, err := ledger.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer led.Close()

	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	led.SetClock(func() time.Time { return now })
	if err := led.Charge("aubrey", 100, 10, 0, 5); err != nil {
		t.Fatal(err)
	}
	// Advance 24 hours: usage must halve to 50.0.
	now = now.Add(24 * time.Hour)
	got := led.Usage("aubrey")
	if got < 49.9 || got > 50.1 {
		t.Fatalf("expected 24h half-life ~50.0, got %f", got)
	}

	// Verify external oMLX pressure hook steps the 4-rung ladder cleanly.
	stateDir := filepath.Join(t.TempDir(), "state")
	store, err := identity.Init(stateDir, identity.Config{
		Name:    "studio",
		Profile: protocol.ProfileFullUser,
	})
	if err != nil {
		t.Fatal(err)
	}
	d, err := daemon.New(store)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()

	res320G := int64(320 * 1024)
	if err := d.Scheduler.ApplyPressure(sched.PressureUpdate{
		Source:         "omlx",
		Level:          protocol.PressureDegraded,
		ReservedMemMiB: &res320G,
	}); err != nil {
		t.Fatal(err)
	}
	ps := d.Scheduler.PressureStatus()
	if ps.LadderRung != 1 || ps.Level != protocol.PressureDegraded {
		t.Fatalf("expected rung 1 degraded, got %+v", ps)
	}
	if err := d.Scheduler.ApplyPressure(sched.PressureUpdate{Source: "omlx", Level: protocol.PressureCritical}); err != nil {
		t.Fatal(err)
	}
	if d.Scheduler.PressureStatus().LadderRung != 3 {
		t.Fatalf("expected rung 3 on critical pressure, got %d", d.Scheduler.PressureStatus().LadderRung)
	}
}

func TestStrictAuditWitnessFailClosedAndTamperDetection(t *testing.T) {
	workDir := filepath.Join(t.TempDir(), "strict")
	_ = os.MkdirAll(workDir, 0700)
	d, store, _, cleanup := startTestNode(t, protocol.ProfileScopedUser, protocol.AuditModeStrict, []string{workDir})
	defer cleanup()

	var mu sync.Mutex
	var witnessed []audit.Receipt
	failWitness := false
	d.Audit.RegisterWitness("host-witness", func(rc audit.Receipt) error {
		mu.Lock()
		defer mu.Unlock()
		if failWitness {
			return errors.New("witness offline")
		}
		witnessed = append(witnessed, rc)
		return nil
	})

	// Succeeds while witness is up.
	if _, err := d.Audit.Append(audit.Event{Action: "exec.submit", Decision: "allowed"}); err != nil {
		t.Fatalf("expected witness append to succeed: %v", err)
	}
	// Fails closed when witness is down.
	mu.Lock()
	failWitness = true
	mu.Unlock()
	if _, err := d.Audit.Append(audit.Event{Action: "exec.submit", Decision: "allowed"}); err == nil {
		t.Fatal("expected strict audit mode to fail closed when witness rejects")
	}

	// Verify tamper detection on exported log.
	logPath := store.Path("audit", "events.jsonl")
	raw, _ := os.ReadFile(logPath)
	tampered := bytes.Replace(raw, []byte("exec.submit"), []byte("exec.tamper"), 1)
	tamperedPath := filepath.Join(t.TempDir(), "tampered.jsonl")
	_ = os.WriteFile(tamperedPath, tampered, 0600)
	if _, err := audit.VerifyFiles(store.Path("node.crt"), tamperedPath, ""); err == nil {
		t.Fatal("expected tampered audit log to fail verification")
	}
}

func TestOutboundReverseDialTunnel(t *testing.T) {
	workDir := filepath.Join(t.TempDir(), "nat-laptop")
	_ = os.MkdirAll(workDir, 0700)
	hostCert, hostPEM, hostFP := setupTestHostCert(t, "Org-Host")

	// Start a mock Host TLS listener accepting POST /api/nodes/v1/reverse upgrades.
	stateDir := filepath.Join(t.TempDir(), "node-state")
	store, err := identity.Init(stateDir, identity.Config{
		Name:         "org-laptop",
		Profile:      protocol.ProfileScopedUser,
		ListenAddr:   "none",
		AllowedRoots: []string{workDir},
	})
	if err != nil {
		t.Fatal(err)
	}

	hostTLS := &tls.Config{
		MinVersion:   tls.VersionTLS13,
		Certificates: []tls.Certificate{hostCert},
		ClientAuth:   tls.RequireAnyClientCert,
	}
	hostLn, err := tls.Listen("tcp", "127.0.0.1:0", hostTLS)
	if err != nil {
		t.Fatal(err)
	}
	defer hostLn.Close()

	peer := identity.PeerGrant{
		HostID:       "srv_org",
		Label:        "Org Host",
		Fingerprint:  hostFP,
		CertPEM:      string(hostPEM),
		Endpoint:     hostLn.Addr().String(),
		Direction:    "outbound",
		Tenant:       "org",
		AllowedRoots: []string{workDir},
		Capabilities: []protocol.Capability{protocol.CapTelemetry, protocol.CapFSRead},
	}
	if err := store.AddOrUpdatePeer(peer); err != nil {
		t.Fatal(err)
	}
	d, err := daemon.New(store)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	// Host side accepts reverse dial, responds 101 Switching Protocols, then sends GET /v1/status!
	resultCh := make(chan string, 1)
	go func() {
		conn, err := hostLn.Accept()
		if err != nil {
			resultCh <- "accept err: " + err.Error()
			return
		}
		defer conn.Close()
		br := bufio.NewReader(conn)
		req, err := http.ReadRequest(br)
		if err != nil {
			resultCh <- "read upgrade err: " + err.Error()
			return
		}
		if req.Header.Get("Upgrade") != daemon.ReverseUpgradeProto {
			resultCh <- "bad upgrade header"
			return
		}
		_, _ = io.WriteString(conn, "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: "+daemon.ReverseUpgradeProto+"\r\n\r\n")

		// Now Host sends an HTTP/1.1 request BACK to the Node over the same TLS connection!
		_, _ = io.WriteString(conn, "GET /v1/status HTTP/1.1\r\nHost: vorteo-node\r\n\r\n")
		resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodGet})
		if err != nil {
			resultCh <- "read status err: " + err.Error()
			return
		}
		defer resp.Body.Close()
		var info protocol.NodeInfo
		if err := json.NewDecoder(resp.Body).Decode(&info); err != nil {
			resultCh <- "decode err: " + err.Error()
			return
		}
		if info.Name != "org-laptop" {
			resultCh <- "wrong name: " + info.Name
			return
		}
		resultCh <- "OK"
		cancel()
	}()

	go func() { _ = d.ServeReverseOnce(ctx, peer) }()

	select {
	case res := <-resultCh:
		if res != "OK" {
			t.Fatalf("reverse dial test failed: %s", res)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("reverse dial test timed out")
	}
}

func TestUpdaterEd25519VerifyAndAutoRollback(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	binBytes := []byte("#!/bin/sh\necho vorteo-node-v2\n")
	sum := sha256.Sum256(binBytes)
	digest := hex.EncodeToString(sum[:])

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(binBytes)
	}))
	defer srv.Close()

	sm, err := updater.SignManifest(updater.ManifestPayload{
		Channel:     "beta",
		Version:     "26.12.101-beta.1",
		WireVersion: protocol.WireVersion,
		PublishedAt: time.Now().Unix(),
		Artifacts: map[string]updater.Artifact{
			"darwin/arm64": {URL: srv.URL + "/bin", SHA256: digest, Size: int64(len(binBytes))},
		},
	}, priv)
	if err != nil {
		t.Fatal(err)
	}

	// Tampered manifest must fail verification.
	bad := sm
	bad.Payload = bytes.Replace(bad.Payload, []byte("beta.1"), []byte("beta.9"), 1)
	if _, err := updater.VerifyManifest(bad, pub); err == nil {
		t.Fatal("expected tampered manifest to fail verification")
	}

	// Setup initial "current" symlink pointing to v1.
	root := t.TempDir()
	v1Path := filepath.Join(root, "releases", "26.12.100", "vorteo-node")
	_ = os.MkdirAll(filepath.Dir(v1Path), 0755)
	_ = os.WriteFile(v1Path, []byte("v1"), 0755)
	currentLink := filepath.Join(root, "current")
	_ = os.Symlink(v1Path, currentLink)

	// 1) Forced health failure must automatically roll back to v1!
	mgr := &updater.Manager{
		ReleasesDir: filepath.Join(root, "releases"),
		CurrentLink: currentLink,
		PrevLink:    filepath.Join(root, "previous"),
		PubKey:      pub,
		RollbackTTL: 400 * time.Millisecond,
		HealthFn:    func(ctx context.Context) error { return errors.New("boot crash") },
	}
	res, err := mgr.ApplyFromManifest(context.Background(), sm, "darwin/arm64")
	if err == nil || !res.RolledBack {
		t.Fatalf("expected automatic rollback on health failure, got res=%+v err=%v", res, err)
	}
	afterTarget, _ := os.Readlink(currentLink)
	if afterTarget != v1Path {
		t.Fatalf("expected symlink rolled back to %s, got %s", v1Path, afterTarget)
	}

	// 2) Passing health check commits the swap cleanly.
	mgr.HealthFn = func(ctx context.Context) error { return nil }
	res, err = mgr.ApplyFromManifest(context.Background(), sm, "darwin/arm64")
	if err != nil || res.RolledBack {
		t.Fatalf("expected clean update, got res=%+v err=%v", res, err)
	}
	afterTarget, _ = os.Readlink(currentLink)
	if !strings.Contains(afterTarget, "26.12.101-beta.1") {
		t.Fatalf("expected symlink pointing to new version, got %s", afterTarget)
	}
}

func TestServiceUnitGeneration(t *testing.T) {
	unit, err := sys.RenderServiceUnit(sys.ServiceSpec{
		BinaryPath: "/usr/local/bin/vorteo-node",
		StateDir:   "/var/lib/vorteo-node",
		User:       "aubrey",
		SystemWide: true,
	})
	if err != nil || !strings.Contains(unit, "vorteo-node") {
		t.Fatalf("RenderServiceUnit failed: %v", err)
	}
}
