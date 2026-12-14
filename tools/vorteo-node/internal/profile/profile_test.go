package profile_test

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/profile"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/sys"
)

func TestResolveInRootRejectsDanglingAndEscapingSymlinks(t *testing.T) {
	base := t.TempDir()
	jail := filepath.Join(base, "jail")
	outside := filepath.Join(base, "outside")
	if err := os.MkdirAll(jail, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(outside, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outside, "secret.txt"), []byte("secret"), 0600); err != nil {
		t.Fatal(err)
	}

	// Dangling leaf symlink pointing outside jail to a non-existent file.
	if err := os.Symlink(filepath.Join(outside, "nonexistent.txt"), filepath.Join(jail, "dangling_leaf")); err != nil {
		t.Fatal(err)
	}
	// Dangling intermediate directory symlink pointing outside jail.
	if err := os.Symlink(filepath.Join(outside, "nonexistent_dir"), filepath.Join(jail, "dangling_dir")); err != nil {
		t.Fatal(err)
	}
	// Existing symlink pointing outside jail.
	if err := os.Symlink(filepath.Join(outside, "secret.txt"), filepath.Join(jail, "escape_leaf")); err != nil {
		t.Fatal(err)
	}

	access, err := profile.Resolve(identity.Config{
		Profile:      protocol.ProfileScopedUser,
		AllowedRoots: []string{jail},
	}, identity.PeerGrant{
		HostID:       "h1",
		Capabilities: []protocol.Capability{protocol.CapFSRead, protocol.CapFSWrite},
	})
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}

	cases := []struct {
		name string
		path string
	}{
		{"dangling leaf", filepath.Join(jail, "dangling_leaf")},
		{"dangling dir child", filepath.Join(jail, "dangling_dir", "sub", "file.txt")},
		{"escape leaf", filepath.Join(jail, "escape_leaf")},
		{"outside direct", filepath.Join(outside, "secret.txt")},
		{"dotdot escape", filepath.Join(jail, "..", "outside", "secret.txt")},
	}
	for _, tc := range cases {
		if _, _, err := access.ResolveInRoot(tc.path); err == nil {
			t.Errorf("%s: expected ResolveInRoot(%q) to fail", tc.name, tc.path)
		}
		if err := access.CheckPath(tc.path); err == nil {
			t.Errorf("%s: expected CheckPath(%q) to fail", tc.name, tc.path)
		}
	}

	// Valid new file inside jail resolves cleanly.
	rootDir, rel, err := access.ResolveInRoot(filepath.Join(jail, "nested", "ok.txt"))
	if err != nil {
		t.Fatalf("expected valid path inside jail, got error: %v", err)
	}
	if rootDir == "" || rel != filepath.Join("nested", "ok.txt") {
		t.Fatalf("unexpected ResolveInRoot result: root=%q rel=%q", rootDir, rel)
	}
}

func TestScopedUserDisablesCapExec(t *testing.T) {
	jail := t.TempDir()
	scoped, err := profile.Resolve(identity.Config{
		Profile:      protocol.ProfileScopedUser,
		AllowedRoots: []string{jail},
	}, identity.PeerGrant{
		HostID:       "h1",
		Capabilities: []protocol.Capability{protocol.CapExec, protocol.CapFSRead, protocol.CapTransfer},
	})
	if err != nil {
		t.Fatalf("Resolve scoped-user: %v", err)
	}
	if err := scoped.RequireCapability(protocol.CapExec); err == nil {
		t.Fatal("expected scoped-user to refuse CapExec even when present in peer grant")
	}
	if err := scoped.RequireCapability(protocol.CapFSRead); err != nil {
		t.Fatalf("expected scoped-user CapFSRead to succeed: %v", err)
	}
	if err := scoped.RequireCapability(protocol.CapTransfer); err != nil {
		t.Fatalf("expected scoped-user CapTransfer to succeed: %v", err)
	}

	full, err := profile.Resolve(identity.Config{
		Profile: protocol.ProfileFullUser,
	}, identity.PeerGrant{
		HostID:       "h1",
		Capabilities: []protocol.Capability{protocol.CapExec},
	})
	if err != nil {
		t.Fatalf("Resolve full-user: %v", err)
	}
	if err := full.RequireCapability(protocol.CapExec); err != nil {
		t.Fatalf("expected full-user CapExec to succeed: %v", err)
	}
}

func TestMultiTenantRejectedAndConfigureCommandSetsPgid(t *testing.T) {
	if _, err := profile.Resolve(identity.Config{
		Profile: protocol.ExecutionProfile("multi-tenant-system"),
	}, identity.PeerGrant{
		HostID:       "h1",
		AllowedRoots: []string{t.TempDir()},
	}); err == nil {
		t.Fatal("expected multi-tenant-system profile to be rejected in zero-root worker")
	}

	cmd := exec.Command("/bin/true")
	sys.ConfigureCommand(cmd)
	if cmd.SysProcAttr == nil || !cmd.SysProcAttr.Setpgid {
		t.Fatal("expected Setpgid=true on ConfigureCommand")
	}
}
