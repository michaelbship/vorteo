package identity_test

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

func TestPeersLiveReloadAndRevokeAllMatchingHostIDs(t *testing.T) {
	stateDir := filepath.Join(t.TempDir(), "state")
	daemonStore, err := identity.Init(stateDir, identity.Config{
		Name:    "live-reload-node",
		Profile: protocol.ProfileFullUser,
	})
	if err != nil {
		t.Fatal(err)
	}
	// Separate Store handle simulating `vorteo-node link` / `unlink` CLI running alongside `serve`.
	cliStore, err := identity.Open(stateDir)
	if err != nil {
		t.Fatal(err)
	}

	cert1, _, fp1, err := identity.GenerateSelfSignedCert("host-v1")
	if err != nil {
		t.Fatal(err)
	}
	cert2, _, fp2, err := identity.GenerateSelfSignedCert("host-v2")
	if err != nil {
		t.Fatal(err)
	}

	// Link two rotated certs under the same HostID via cliStore.
	for _, item := range []struct {
		pem []byte
		fp  string
	}{{cert1, fp1}, {cert2, fp2}} {
		if err := cliStore.AddOrUpdatePeer(identity.PeerGrant{
			HostID:       "srv_shared",
			Label:        "Shared Host",
			Fingerprint:  item.fp,
			CertPEM:      string(item.pem),
			Direction:    "inbound",
			Capabilities: []protocol.Capability{protocol.CapTelemetry},
		}); err != nil {
			t.Fatal(err)
		}
	}

	// Running daemonStore MUST see both newly linked peers immediately without restart!
	if _, ok := daemonStore.LookupPeer(fp1); !ok {
		t.Fatal("expected daemonStore to live-reload newly linked peer fp1")
	}
	if _, ok := daemonStore.LookupPeer(fp2); !ok {
		t.Fatal("expected daemonStore to live-reload newly linked peer fp2")
	}
	if len(daemonStore.ListPeers()) != 2 {
		t.Fatalf("expected 2 peers in ListPeers, got %d", len(daemonStore.ListPeers()))
	}

	// Revoke by HostID via cliStore: MUST revoke BOTH certs!
	if _, err := cliStore.RevokePeer("srv_shared"); err != nil {
		t.Fatal(err)
	}
	if _, ok := daemonStore.LookupPeer(fp1); ok {
		t.Fatal("expected fp1 to be revoked after live reload")
	}
	if _, ok := daemonStore.LookupPeer(fp2); ok {
		t.Fatal("expected fp2 to be revoked after live reload")
	}
}

func TestPairingTokenExpiryAndNonceReplayProtection(t *testing.T) {
	_, certPEM, fp, err := identity.GenerateSelfSignedCert("host-pair")
	if err != nil {
		t.Fatal(err)
	}
	// Encode/decode rejects zero/negative ExpiresAt.
	if _, err := protocol.EncodePairingToken(protocol.PairingToken{
		HostID:          "h1",
		HostFingerprint: fp,
		HostCertPEM:     string(certPEM),
		Nonce:           "n1",
		ExpiresAt:       0,
	}); err == nil {
		t.Fatal("expected EncodePairingToken to reject zero expiresAt")
	}

	now := time.Unix(1_700_000_000, 0)
	tokStr, err := protocol.EncodePairingToken(protocol.PairingToken{
		HostID:          "h1",
		HostFingerprint: fp,
		HostCertPEM:     string(certPEM),
		Nonce:           "nonce-abc",
		ExpiresAt:       now.Add(5 * time.Minute).Unix(),
	})
	if err != nil {
		t.Fatal(err)
	}
	tok, err := protocol.DecodePairingToken(tokStr, now)
	if err != nil {
		t.Fatalf("DecodePairingToken: %v", err)
	}
	if _, err := protocol.DecodePairingToken(tokStr, now.Add(6*time.Minute)); err == nil {
		t.Fatal("expected expired pairing token to be rejected")
	}

	store, err := identity.Init(filepath.Join(t.TempDir(), "state"), identity.Config{
		Name:    "nonce-node",
		Profile: protocol.ProfileFullUser,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.ConsumePairingNonce(tok.Nonce, tok.ExpiresAt, now); err != nil {
		t.Fatalf("first ConsumePairingNonce failed: %v", err)
	}
	// Replay must be rejected even across Store reopen!
	reopened, err := identity.Open(store.Root)
	if err != nil {
		t.Fatal(err)
	}
	if err := reopened.ConsumePairingNonce(tok.Nonce, tok.ExpiresAt, now.Add(time.Minute)); err == nil {
		t.Fatal("expected pairing nonce replay to be rejected")
	}
}
