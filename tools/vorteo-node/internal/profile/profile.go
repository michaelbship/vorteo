// Package profile enforces execution-profile boundaries (full-user, scoped-user,
// multi-tenant-system), capability checks, and open-time symlink/hardlink/path-jail guards.
package profile

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

// AccessContext is the resolved OS and filesystem authorization for one RPC call.
type AccessContext struct {
	Profile      protocol.ExecutionProfile
	Peer         identity.PeerGrant
	AllowedRoots []string // empty means unrestricted (only valid for full-user)
	DefaultRoot  string
	OSUser       string // non-empty in multi-tenant-system
}

// Resolve builds the effective AccessContext for a peer under the Node's local profile.
// A remote Host can never escalate beyond what the Node locally granted.
func Resolve(cfg identity.Config, peer identity.PeerGrant) (AccessContext, error) {
	if peer.Revoked {
		return AccessContext{}, errors.New("peer is revoked")
	}
	ctx := AccessContext{
		Profile: cfg.Profile,
		Peer:    peer,
	}
	switch cfg.Profile {
	case protocol.ProfileFullUser:
		// Full signed-in user account access unless explicit roots were narrowed on the peer.
		ctx.AllowedRoots = cleanAbsPaths(peer.AllowedRoots)
		ctx.DefaultRoot = firstNonEmpty(peer.DefaultRoot, cfg.DefaultRoot, userHomeDir())
		return ctx, nil

	case protocol.ProfileScopedUser:
		roots := cleanAbsPaths(peer.AllowedRoots)
		if len(roots) == 0 {
			roots = cleanAbsPaths(cfg.AllowedRoots)
		}
		if len(roots) == 0 {
			return AccessContext{}, errors.New("scoped-user profile requires at least one allowed root")
		}
		ctx.AllowedRoots = roots
		ctx.DefaultRoot = firstNonEmpty(peer.DefaultRoot, cfg.DefaultRoot, roots[0])
		if err := ctx.CheckPath(ctx.DefaultRoot); err != nil {
			return AccessContext{}, fmt.Errorf("default root outside allowed roots: %w", err)
		}
		return ctx, nil

	case protocol.ProfileMultiTenantSystem:
		if peer.OSUser == "" {
			return AccessContext{}, errors.New("multi-tenant-system profile requires osUser mapping for peer")
		}
		if peer.OSUser == "root" {
			return AccessContext{}, errors.New("multi-tenant-system profile refuses root osUser")
		}
		roots := cleanAbsPaths(peer.AllowedRoots)
		if len(roots) == 0 {
			return AccessContext{}, errors.New("multi-tenant-system profile requires explicit tenant allowedRoots")
		}
		ctx.OSUser = peer.OSUser
		ctx.AllowedRoots = roots
		ctx.DefaultRoot = firstNonEmpty(peer.DefaultRoot, roots[0])
		if err := ctx.CheckPath(ctx.DefaultRoot); err != nil {
			return AccessContext{}, fmt.Errorf("tenant default root outside allowed roots: %w", err)
		}
		return ctx, nil

	default:
		return AccessContext{}, fmt.Errorf("unsupported execution profile: %q", cfg.Profile)
	}
}

// RequireCapability verifies the peer holds the requested capability.
func (a AccessContext) RequireCapability(cap protocol.Capability) error {
	if slices.Contains(a.Peer.Capabilities, cap) {
		return nil
	}
	return fmt.Errorf("capability %q not granted to host %s", cap, a.Peer.HostID)
}

// ResolvePath resolves a caller-supplied path (relative to DefaultRoot if not absolute)
// and enforces profile path boundaries.
func (a AccessContext) ResolvePath(raw string) (string, error) {
	if raw == "" {
		raw = a.DefaultRoot
	}
	if strings.ContainsRune(raw, 0) {
		return "", errors.New("invalid NUL byte in path")
	}
	if raw == "~" {
		raw = a.DefaultRoot
	} else if strings.HasPrefix(raw, "~/") {
		raw = filepath.Join(a.DefaultRoot, raw[2:])
	}
	if !filepath.IsAbs(raw) {
		raw = filepath.Join(a.DefaultRoot, raw)
	}
	cleaned := filepath.Clean(raw)
	if err := a.CheckPath(cleaned); err != nil {
		return "", err
	}
	return cleaned, nil
}

// CheckPath validates that target (and its real symlink-resolved ancestry) stays
// strictly within AllowedRoots whenever the profile restricts filesystem roots.
func (a AccessContext) CheckPath(target string) error {
	if !filepath.IsAbs(target) {
		return errors.New("path must be absolute")
	}
	if len(a.AllowedRoots) == 0 {
		if a.Profile == protocol.ProfileFullUser {
			return nil
		}
		return errors.New("no allowed roots configured")
	}
	cleaned := filepath.Clean(target)
	resolved, err := resolveExistingPrefix(cleaned)
	if err != nil {
		return err
	}
	for _, root := range a.AllowedRoots {
		realRoot, err := resolveExistingPrefix(root)
		if err != nil {
			continue
		}
		if isWithin(resolved, realRoot) {
			return nil
		}
	}
	return fmt.Errorf("path %q is outside granted roots", target)
}

// OpenRegularNoFollow safely opens an existing regular file under the profile jail,
// refusing symlinks at the leaf and rejecting extra hard links when strictSingleLink is true.
func (a AccessContext) OpenRegularNoFollow(rawPath string, flags int, strictSingleLink bool) (*os.File, os.FileInfo, string, error) {
	resolved, err := a.ResolvePath(rawPath)
	if err != nil {
		return nil, nil, "", err
	}
	// Verify every existing parent directory stays inside AllowedRoots before open.
	if err := a.CheckPath(filepath.Dir(resolved)); err != nil {
		return nil, nil, "", err
	}
	f, err := os.OpenFile(resolved, flags|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, nil, "", err
	}
	info, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, nil, "", err
	}
	if !info.Mode().IsRegular() {
		f.Close()
		return nil, nil, "", errors.New("target is not a regular file")
	}
	// Post-open verification: ensure the opened fd matches the path's current inode (TOCTOU guard).
	linfo, err := os.Lstat(resolved)
	if err != nil || !os.SameFile(info, linfo) {
		f.Close()
		return nil, nil, "", errors.New("file identity changed during open")
	}
	if strictSingleLink {
		if st, ok := info.Sys().(*syscall.Stat_t); ok && st.Nlink > 1 {
			f.Close()
			return nil, nil, "", errors.New("refusing file with extra hard links")
		}
	}
	return f, info, FileID(info), nil
}

// FileID returns the OS device:inode identity string for a FileInfo.
func FileID(info os.FileInfo) string {
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		return fmt.Sprintf("%d:%d", st.Dev, st.Ino)
	}
	return ""
}

// IsMacOSTCCProtected returns true if path falls under macOS TCC-guarded user folders.
func IsMacOSTCCProtected(path string) bool {
	home := userHomeDir()
	if home == "" {
		return false
	}
	cleaned := filepath.Clean(path)
	for _, folder := range []string{"Desktop", "Documents", "Downloads"} {
		guarded := filepath.Join(home, folder)
		if isWithin(cleaned, guarded) {
			return true
		}
	}
	return false
}

// resolveExistingPrefix resolves symlinks for the deepest existing ancestor of p
// and appends the remaining non-existent path components.
func resolveExistingPrefix(p string) (string, error) {
	cleaned := filepath.Clean(p)
	var tail []string
	cur := cleaned
	for {
		realPath, err := filepath.EvalSymlinks(cur)
		if err == nil {
			for i := len(tail) - 1; i >= 0; i-- {
				realPath = filepath.Join(realPath, tail[i])
			}
			return filepath.Clean(realPath), nil
		}
		if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return cleaned, nil
		}
		tail = append(tail, filepath.Base(cur))
		cur = parent
	}
}

func isWithin(path, root string) bool {
	if path == root {
		return true
	}
	if root == string(filepath.Separator) {
		return strings.HasPrefix(path, root)
	}
	return strings.HasPrefix(path, root+string(filepath.Separator))
}

func cleanAbsPaths(in []string) []string {
	out := make([]string, 0, len(in))
	for _, p := range in {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		if p == "~" {
			p = userHomeDir()
		} else if strings.HasPrefix(p, "~/") {
			p = filepath.Join(userHomeDir(), p[2:])
		}
		if filepath.IsAbs(p) {
			out = append(out, filepath.Clean(p))
		}
	}
	return out
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func userHomeDir() string {
	h, _ := os.UserHomeDir()
	return h
}
