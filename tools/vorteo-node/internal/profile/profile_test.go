package profile_test

import (
	"errors"
	"os"
	"os/exec"
	"os/user"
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

func TestLookupOSUserRejectsRootAndPopulatesGroups(t *testing.T) {
	if _, err := sys.LookupOSUser("root"); !errors.Is(err, sys.ErrPrivilegedOSUser) {
		t.Fatalf("expected ErrPrivilegedOSUser for root, got %v", err)
	}
	if _, err := sys.LookupOSUser("0"); !errors.Is(err, sys.ErrPrivilegedOSUser) {
		t.Fatalf("expected ErrPrivilegedOSUser for '0', got %v", err)
	}

	cur, err := user.Current()
	if err != nil {
		t.Skip("user.Current unavailable")
	}
	if cur.Uid == "0" || cur.Gid == "0" {
		t.Skip("running as root/gid 0")
	}
	info, err := sys.LookupOSUser(cur.Username)
	if err != nil {
		t.Fatalf("LookupOSUser(%q): %v", cur.Username, err)
	}
	if info.UID == 0 || info.GID == 0 {
		t.Fatalf("expected non-zero uid/gid, got %+v", info)
	}
	cmd := exec.Command("/bin/true")
	sys.ConfigureCommand(cmd, &info)
	if cmd.SysProcAttr == nil || cmd.SysProcAttr.Credential == nil {
		t.Fatal("expected Credential populated")
	}
	if len(info.Groups) > 0 && len(cmd.SysProcAttr.Credential.Groups) != len(info.Groups) {
		t.Fatalf("expected %d groups on Credential, got %d", len(info.Groups), len(cmd.SysProcAttr.Credential.Groups))
	}
}
