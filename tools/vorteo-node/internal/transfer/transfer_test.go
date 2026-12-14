package transfer_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/audit"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/profile"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/transfer"
)

func setupTransfer(t *testing.T, mode protocol.AuditMode) (*transfer.Manager, *audit.Logger) {
	t.Helper()
	stateDir := filepath.Join(t.TempDir(), "state")
	store, err := identity.Init(stateDir, identity.Config{
		Name:      "xfer-test",
		Profile:   protocol.ProfileScopedUser,
		AuditMode: mode,
	})
	if err != nil {
		t.Fatal(err)
	}
	aud, err := audit.Open(store.Path("audit"), store.Config().NodeID, store.FP, store.Key, mode)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = aud.Close() })
	mgr, err := transfer.New(store.Path("transfers"), aud)
	if err != nil {
		t.Fatal(err)
	}
	return mgr, aud
}

func TestTransferChunkSizeCapAndTenantPartialIsolation(t *testing.T) {
	mgr, _ := setupTransfer(t, protocol.AuditModeBuffered)
	rootA := filepath.Join(t.TempDir(), "tenantA")
	rootB := filepath.Join(t.TempDir(), "tenantB")
	_ = os.MkdirAll(rootA, 0700)
	_ = os.MkdirAll(rootB, 0700)

	accessA := profile.AccessContext{
		Profile:      protocol.ProfileScopedUser,
		AllowedRoots: []string{rootA},
		DefaultRoot:  rootA,
		Peer:         identity.PeerGrant{HostID: "hA", Tenant: "tenant-a", Capabilities: []protocol.Capability{protocol.CapTransfer}},
	}
	accessB := profile.AccessContext{
		Profile:      protocol.ProfileScopedUser,
		AllowedRoots: []string{rootB},
		DefaultRoot:  rootB,
		Peer:         identity.PeerGrant{HostID: "hB", Tenant: "tenant-b", Capabilities: []protocol.Capability{protocol.CapTransfer}},
	}

	// Init with TotalBytes == 0 (unknown size).
	st, err := mgr.Init(accessA, protocol.TransferInitRequest{
		TransferID: "xfer_cap",
		Direction:  "push",
		Path:       filepath.Join(rootA, "data.bin"),
		TotalBytes: 0,
	})
	if err != nil {
		t.Fatalf("Init: %v", err)
	}

	// Oversized chunk (> 4 MiB) must be rejected BEFORE writing anything to disk.
	oversized := bytes.Repeat([]byte("A"), int(protocol.DefaultChunkBytes)+1)
	if _, err := mgr.WriteChunk("tenant-a", st.TransferID, 0, bytes.NewReader(oversized)); err == nil {
		t.Fatal("expected oversized chunk to be rejected")
	}
	stAfter, err := mgr.Status("tenant-a", st.TransferID)
	if err != nil || stAfter.ReceivedBytes != 0 {
		t.Fatalf("expected ReceivedBytes to stay 0 after rejected chunk, got %+v err=%v", stAfter, err)
	}

	// Another tenant cannot hijack or resume tenant-a's transferID.
	if _, err := mgr.Init(accessB, protocol.TransferInitRequest{
		TransferID: "xfer_cap",
		Direction:  "push",
		Path:       filepath.Join(rootB, "data.bin"),
	}); err == nil {
		t.Fatal("expected cross-tenant transferId reuse to be rejected")
	}
}

func TestTransferLogBeforeMutateStrictAndPullCompletionAudit(t *testing.T) {
	mgr, aud := setupTransfer(t, protocol.AuditModeStrict)
	jail := filepath.Join(t.TempDir(), "jail")
	_ = os.MkdirAll(jail, 0700)

	witnessDown := false
	aud.RegisterWitness("w1", func(rc audit.Receipt) error {
		if witnessDown {
			return errors.New("witness offline")
		}
		return nil
	})

	access := profile.AccessContext{
		Profile:      protocol.ProfileScopedUser,
		AllowedRoots: []string{jail},
		DefaultRoot:  jail,
		Peer:         identity.PeerGrant{HostID: "h1", Tenant: "t1", Capabilities: []protocol.Capability{protocol.CapTransfer}},
	}

	payload := []byte("hello-transfer-payload")
	sum := sha256.Sum256(payload)
	digest := hex.EncodeToString(sum[:])
	dst := filepath.Join(jail, "published.bin")

	st, err := mgr.Init(access, protocol.TransferInitRequest{
		Direction:      "push",
		Path:           dst,
		TotalBytes:     int64(len(payload)),
		ExpectedSHA256: digest,
	})
	if err != nil {
		t.Fatalf("Init push: %v", err)
	}
	if _, err := mgr.WriteChunk("t1", st.TransferID, 0, bytes.NewReader(payload)); err != nil {
		t.Fatalf("WriteChunk: %v", err)
	}

	// Witness goes down BEFORE CompletePush -> MUST fail without publishing dst!
	witnessDown = true
	if _, err := mgr.CompletePush(access, st.TransferID); err == nil {
		t.Fatal("expected CompletePush to fail in strict mode when witness is down")
	}
	if _, err := os.Stat(dst); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("destination file was published despite strict audit intent failure!")
	}

	// Witness recovers -> CompletePush succeeds.
	witnessDown = false
	if _, err := mgr.CompletePush(access, st.TransferID); err != nil {
		t.Fatalf("CompletePush after witness recovery failed: %v", err)
	}

	// Pull transfer logs transfer.complete when final chunk is read.
	pullSt, err := mgr.Init(access, protocol.TransferInitRequest{
		Direction: "pull",
		Path:      dst,
	})
	if err != nil {
		t.Fatalf("Init pull: %v", err)
	}
	var out bytes.Buffer
	if _, err := mgr.ReadChunk(access, pullSt.TransferID, 0, int64(len(payload)), &out); err != nil {
		t.Fatalf("ReadChunk: %v", err)
	}
	if !bytes.Equal(out.Bytes(), payload) {
		t.Fatal("pulled bytes mismatch")
	}
	events, err := aud.ReadRange(0, 100)
	if err != nil {
		t.Fatal(err)
	}
	foundPullComplete := false
	for _, ev := range events {
		if ev.Record.Event.Action == "transfer.complete" &&
			ev.Record.Event.Decision == "allowed" &&
			ev.Record.Event.Metadata["direction"] == "pull" {
			foundPullComplete = true
		}
	}
	if !foundPullComplete {
		t.Fatal("expected transfer.complete audit event for pull completion")
	}
}

func TestTransferSessionTTLEvictionAndHelperModes(t *testing.T) {
	mgr, _ := setupTransfer(t, protocol.AuditModeBuffered)
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	mgr.SetClock(func() time.Time { return now })
	mgr.SessionTTL = 10 * time.Minute

	jail := filepath.Join(t.TempDir(), "jail")
	_ = os.MkdirAll(jail, 0700)
	access := profile.AccessContext{
		Profile:      protocol.ProfileScopedUser,
		AllowedRoots: []string{jail},
		DefaultRoot:  jail,
		Peer:         identity.PeerGrant{HostID: "h1", Tenant: "t1", Capabilities: []protocol.Capability{protocol.CapTransfer}},
	}
	st, err := mgr.Init(access, protocol.TransferInitRequest{
		TransferID: "xfer_ttl",
		Direction:  "push",
		Path:       filepath.Join(jail, "stale.bin"),
		TotalBytes: 10,
	})
	if err != nil {
		t.Fatal(err)
	}
	now = now.Add(15 * time.Minute)
	if _, err := mgr.Status("t1", st.TransferID); err == nil {
		t.Fatal("expected expired transfer session to be evicted")
	}

	// Test transfer.RunHelper directly (publish + pull-stat + pull-chunk) without root.
	data := []byte("helper-stream-payload-12345")
	sum := sha256.Sum256(data)
	digest := hex.EncodeToString(sum[:])
	target := filepath.Join(jail, "sub", "via-helper.bin")

	hdr, _ := json.Marshal(transfer.PushPublishRequest{
		Access:         access,
		TargetPath:     target,
		ExpectedSHA256: digest,
		ExpectedSize:   int64(len(data)),
		Overwrite:      false,
	})
	var pubIn bytes.Buffer
	pubIn.Write(hdr)
	pubIn.WriteByte('\n')
	pubIn.Write(data)
	var pubOut bytes.Buffer
	if err := transfer.RunHelper("transfer-push-publish", &pubIn, &pubOut); err != nil {
		t.Fatalf("RunHelper push-publish: %v", err)
	}
	var pubResp transfer.PushPublishResponse
	if err := json.Unmarshal(pubOut.Bytes(), &pubResp); err != nil || pubResp.Error != "" {
		t.Fatalf("push-publish resp error: %+v err=%v", pubResp, err)
	}

	// pull-stat via RunHelper.
	statIn, _ := json.Marshal(transfer.PullStatRequest{Access: access, Path: target})
	var statOut bytes.Buffer
	if err := transfer.RunHelper("transfer-pull-stat", bytes.NewReader(statIn), &statOut); err != nil {
		t.Fatalf("RunHelper pull-stat: %v", err)
	}
	var statResp transfer.PullStatResponse
	if err := json.Unmarshal(statOut.Bytes(), &statResp); err != nil || statResp.Error != "" || statResp.SHA256 != digest {
		t.Fatalf("pull-stat resp unexpected: %+v err=%v", statResp, err)
	}

	// pull-chunk via RunHelper.
	chunkIn, _ := json.Marshal(transfer.PullChunkRequest{
		Access:         access,
		Path:           target,
		ExpectedFileID: statResp.FileID,
		Offset:         7,
		Length:         6,
	})
	var chunkOut bytes.Buffer
	if err := transfer.RunHelper("transfer-pull-chunk", bytes.NewReader(chunkIn), &chunkOut); err != nil {
		t.Fatalf("RunHelper pull-chunk: %v", err)
	}
	if chunkOut.String() != "stream" {
		t.Fatalf("expected chunk 'stream', got %q", chunkOut.String())
	}
}
