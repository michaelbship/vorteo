package fsops_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/audit"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/fsops"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/profile"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

func setupFSHandler(t *testing.T, mode protocol.AuditMode) (*fsops.Handler, *audit.Logger, string) {
	t.Helper()
	stateDir := filepath.Join(t.TempDir(), "state")
	store, err := identity.Init(stateDir, identity.Config{
		Name:      "fs-test",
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
	return fsops.New(aud), aud, stateDir
}

func TestFSLogBeforeMutateStrictBlocksWriteAndDelete(t *testing.T) {
	h, aud, _ := setupFSHandler(t, protocol.AuditModeStrict)
	jail := filepath.Join(t.TempDir(), "jail")
	if err := os.MkdirAll(jail, 0700); err != nil {
		t.Fatal(err)
	}
	existing := filepath.Join(jail, "keep.txt")
	if err := os.WriteFile(existing, []byte("original"), 0644); err != nil {
		t.Fatal(err)
	}
	// Witness rejects every event.
	aud.RegisterWitness("strict-down", func(rc audit.Receipt) error {
		return errors.New("witness unreachable")
	})

	access, err := profile.Resolve(identity.Config{
		Profile:      protocol.ProfileScopedUser,
		AllowedRoots: []string{jail},
	}, identity.PeerGrant{
		HostID:       "h1",
		Tenant:       "t1",
		Capabilities: []protocol.Capability{protocol.CapFSRead, protocol.CapFSWrite},
	})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := h.Execute(access, protocol.FSRequest{Action: "write", Path: filepath.Join(jail, "new.txt"), Content: "should-not-exist"}); err == nil {
		t.Fatal("expected strict audit witness failure to block write")
	}
	if _, err := os.Stat(filepath.Join(jail, "new.txt")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("file was mutated despite strict audit intent failure")
	}

	if _, err := h.Execute(access, protocol.FSRequest{Action: "delete", Path: existing}); err == nil {
		t.Fatal("expected strict audit witness failure to block delete")
	}
	if _, err := os.Stat(existing); err != nil {
		t.Fatalf("existing file was deleted despite strict audit intent failure: %v", err)
	}

	if _, err := h.Execute(access, protocol.FSRequest{Action: "mkdir", Path: filepath.Join(jail, "newdir")}); err == nil {
		t.Fatal("expected strict audit witness failure to block mkdir")
	}
	if _, err := os.Stat(filepath.Join(jail, "newdir")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("directory was created despite strict audit intent failure")
	}
}

func TestFSSearchAndWriteRejectDanglingAndEscapingSymlinks(t *testing.T) {
	h, _, _ := setupFSHandler(t, protocol.AuditModeBuffered)
	base := t.TempDir()
	jail := filepath.Join(base, "jail")
	outside := filepath.Join(base, "outside")
	_ = os.MkdirAll(jail, 0700)
	_ = os.MkdirAll(outside, 0700)
	_ = os.WriteFile(filepath.Join(outside, "secret.txt"), []byte("NEEDLE_SECRET\n"), 0600)
	_ = os.WriteFile(filepath.Join(jail, "safe.txt"), []byte("NEEDLE_SAFE\n"), 0600)
	_ = os.Symlink(filepath.Join(outside, "secret.txt"), filepath.Join(jail, "link_secret.txt"))
	_ = os.Symlink(filepath.Join(outside, "pwn.txt"), filepath.Join(jail, "dangling_pwn.txt"))
	_ = os.Symlink(filepath.Join(outside, "pwn_dir"), filepath.Join(jail, "dangling_dir"))

	access, err := profile.Resolve(identity.Config{
		Profile:      protocol.ProfileScopedUser,
		AllowedRoots: []string{jail},
	}, identity.PeerGrant{
		HostID:       "h1",
		Tenant:       "t1",
		Capabilities: []protocol.Capability{protocol.CapFSRead, protocol.CapFSWrite},
	})
	if err != nil {
		t.Fatal(err)
	}

	// Write through dangling symlink must fail and never create outside/pwn.txt.
	if _, err := h.Execute(access, protocol.FSRequest{Action: "write", Path: filepath.Join(jail, "dangling_pwn.txt"), Content: "pwned"}); err == nil {
		t.Fatal("expected write through dangling symlink to fail")
	}
	if _, err := os.Stat(filepath.Join(outside, "pwn.txt")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("dangling symlink write escaped jail!")
	}

	// Mkdir through dangling dir symlink must fail.
	if _, err := h.Execute(access, protocol.FSRequest{Action: "mkdir", Path: filepath.Join(jail, "dangling_dir", "sub")}); err == nil {
		t.Fatal("expected mkdir through dangling dir symlink to fail")
	}
	if _, err := os.Stat(filepath.Join(outside, "pwn_dir")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("dangling symlink mkdir escaped jail!")
	}

	// Search must only match safe.txt, never secret.txt via symlink.
	resp, err := h.Execute(access, protocol.FSRequest{Action: "search", Path: jail, Query: "NEEDLE"})
	if err != nil {
		t.Fatalf("search failed: %v", err)
	}
	if len(resp.Matches) != 1 || filepath.Base(resp.Matches[0].Path) != "safe.txt" {
		t.Fatalf("unexpected search matches (possible symlink leak): %+v", resp.Matches)
	}
}

func TestRunHelperDirectlyWithoutRoot(t *testing.T) {
	jail := filepath.Join(t.TempDir(), "tenant")
	_ = os.MkdirAll(jail, 0700)

	access := profile.AccessContext{
		Profile:      protocol.ProfileScopedUser,
		AllowedRoots: []string{jail},
		DefaultRoot:  jail,
		Peer: identity.PeerGrant{
			HostID:       "h1",
			Tenant:       "t1",
			Capabilities: []protocol.Capability{protocol.CapFSRead, protocol.CapFSWrite},
		},
	}

	reqBytes, _ := json.Marshal(fsops.HelperRequest{
		Access: access,
		Request: protocol.FSRequest{
			Action:  "write",
			Path:    filepath.Join(jail, "sub", "hello.txt"),
			Content: "helper-ok",
		},
	})
	var out bytes.Buffer
	if err := fsops.RunHelper(bytes.NewReader(reqBytes), &out); err != nil {
		t.Fatalf("RunHelper write: %v", err)
	}
	var hresp fsops.HelperResponse
	if err := json.Unmarshal(out.Bytes(), &hresp); err != nil {
		t.Fatalf("unmarshal helper resp: %v", err)
	}
	if hresp.Error != "" || hresp.Response.Bytes != 9 {
		t.Fatalf("unexpected helper write resp: %+v", hresp)
	}
	got, err := os.ReadFile(filepath.Join(jail, "sub", "hello.txt"))
	if err != nil || string(got) != "helper-ok" {
		t.Fatalf("unexpected file contents: %q err=%v", string(got), err)
	}
}
