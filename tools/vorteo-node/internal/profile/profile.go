// Package profile enforces execution-profile boundaries (full-user, scoped-user,
// multi-tenant-system), capability checks, and open-time symlink/hardlink/path-jail guards.
package profile

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/sys"
)

// AccessContext is the resolved OS and filesystem authorization for one RPC call.
type AccessContext struct {
	Profile      protocol.ExecutionProfile `json:"profile"`
	Peer         identity.PeerGrant        `json:"peer"`
	AllowedRoots []string                  `json:"allowedRoots,omitempty"` // empty means unrestricted (only valid for full-user)
	DefaultRoot  string                    `json:"defaultRoot,omitempty"`
	OSUser       string                    `json:"osUser,omitempty"` // non-empty in multi-tenant-system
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
		// scoped-user enforces kernel-rooted fs/transfer via os.OpenRoot, but cannot
		// OS-jail arbitrary child processes without a dedicated OS user; strip CapExec.
		var filteredCaps []protocol.Capability
		for _, c := range peer.Capabilities {
			if c != protocol.CapExec {
				filteredCaps = append(filteredCaps, c)
			}
		}
		ctx.Peer.Capabilities = filteredCaps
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
		if peer.OSUser == "root" || peer.OSUser == "0" {
			return AccessContext{}, errors.New("multi-tenant-system profile refuses root osUser")
		}
		if _, err := sys.LookupOSUser(peer.OSUser); errors.Is(err, sys.ErrPrivilegedOSUser) {
			return AccessContext{}, fmt.Errorf("multi-tenant-system profile refuses privileged osUser %q: %w", peer.OSUser, err)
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
	if cap == protocol.CapExec && a.Profile == protocol.ProfileScopedUser {
		return errors.New("capability \"exec\" is disabled under scoped-user profile: child processes cannot be OS-jailed to allowed roots without a dedicated OS user; use full-user or multi-tenant-system")
	}
	if slices.Contains(a.Peer.Capabilities, cap) {
		return nil
	}
	return fmt.Errorf("capability %q not granted to host %s", cap, a.Peer.HostID)
}

// ResolvePath resolves a caller-supplied path (relative to DefaultRoot if not absolute)
// and enforces profile path boundaries.
func (a AccessContext) ResolvePath(raw string) (string, error) {
	cleaned, err := a.normalizeRawPath(raw)
	if err != nil {
		return "", err
	}
	if err := a.CheckPath(cleaned); err != nil {
		return "", err
	}
	return cleaned, nil
}

// ResolveInRoot resolves a caller-supplied path into a canonical jail root directory and
// root-relative path suitable for Go 1.24 os.OpenRoot(rootDir).
// Dangling symlinks are rejected. For unrestricted full-user access (no AllowedRoots),
// rootDir is "" and relPath is the cleaned absolute path.
func (a AccessContext) ResolveInRoot(raw string) (rootDir string, relPath string, err error) {
	cleaned, err := a.normalizeRawPath(raw)
	if err != nil {
		return "", "", err
	}
	resolved, err := resolveExistingPrefix(cleaned)
	if err != nil {
		return "", "", err
	}
	if len(a.AllowedRoots) == 0 {
		if a.Profile == protocol.ProfileFullUser {
			return "", cleaned, nil
		}
		return "", "", errors.New("no allowed roots configured")
	}
	for _, root := range a.AllowedRoots {
		realRoot, err := resolveExistingPrefix(root)
		if err != nil {
			continue
		}
		if !isWithin(resolved, realRoot) {
			continue
		}
		rel, err := filepath.Rel(realRoot, resolved)
		if err != nil {
			continue
		}
		rel = filepath.Clean(rel)
		if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
			continue
		}
		return realRoot, rel, nil
	}
	return "", "", fmt.Errorf("path %q is outside granted roots", cleaned)
}

func (a AccessContext) normalizeRawPath(raw string) (string, error) {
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
	return filepath.Clean(raw), nil
}

// CheckPath validates that target (and its real symlink-resolved ancestry) stays
// strictly within AllowedRoots whenever the profile restricts filesystem roots,
// and rejects dangling symlinks.
func (a AccessContext) CheckPath(target string) error {
	if !filepath.IsAbs(target) {
		return errors.New("path must be absolute")
	}
	if strings.ContainsRune(target, 0) {
		return errors.New("invalid NUL byte in path")
	}
	cleaned := filepath.Clean(target)
	resolved, err := resolveExistingPrefix(cleaned)
	if err != nil {
		return err
	}
	if len(a.AllowedRoots) == 0 {
		if a.Profile == protocol.ProfileFullUser {
			return nil
		}
		return errors.New("no allowed roots configured")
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

// OpenRegularNoFollow safely opens an existing regular file under the profile jail using
// os.OpenRoot when roots are restricted, refusing symlinks and optional extra hard links.
func (a AccessContext) OpenRegularNoFollow(rawPath string, flags int, strictSingleLink bool) (*os.File, os.FileInfo, string, error) {
	rootDir, relPath, err := a.ResolveInRoot(rawPath)
	if err != nil {
		return nil, nil, "", err
	}
	var (
		f     *os.File
		linfo os.FileInfo
	)
	if rootDir != "" {
		r, err := os.OpenRoot(rootDir)
		if err != nil {
			return nil, nil, "", err
		}
		defer r.Close()
		f, err = r.OpenFile(relPath, flags|syscall.O_NOFOLLOW, 0)
		if err != nil {
			return nil, nil, "", err
		}
		linfo, err = r.Lstat(relPath)
		if err != nil {
			f.Close()
			return nil, nil, "", err
		}
	} else {
		f, err = os.OpenFile(relPath, flags|syscall.O_NOFOLLOW, 0)
		if err != nil {
			return nil, nil, "", err
		}
		linfo, err = os.Lstat(relPath)
		if err != nil {
			f.Close()
			return nil, nil, "", err
		}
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
	if linfo.Mode()&os.ModeSymlink != 0 || !os.SameFile(info, linfo) {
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

// MkdirAllInRoot creates rel and any missing parent directories strictly inside r,
// refusing symlinks at every path component (compatible with Go 1.24 os.Root).
func MkdirAllInRoot(r *os.Root, rel string, perm os.FileMode) error {
	rel = filepath.Clean(rel)
	if rel == "." || rel == "" {
		return nil
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return fmt.Errorf("invalid root-relative directory path %q", rel)
	}
	parts := strings.Split(rel, string(filepath.Separator))
	cur := ""
	for _, part := range parts {
		if part == "" || part == "." {
			continue
		}
		if cur == "" {
			cur = part
		} else {
			cur = filepath.Join(cur, part)
		}
		info, err := r.Lstat(cur)
		if err == nil {
			if info.Mode()&os.ModeSymlink != 0 {
				return fmt.Errorf("refusing symlink in directory path %q", cur)
			}
			if !info.IsDir() {
				return fmt.Errorf("path component %q is not a directory", cur)
			}
			continue
		}
		if !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if err := r.Mkdir(cur, perm); err != nil {
			// Handle benign race if another writer created the same directory.
			if info2, err2 := r.Lstat(cur); err2 == nil && info2.Mode()&os.ModeSymlink == 0 && info2.IsDir() {
				continue
			}
			return err
		}
	}
	return nil
}

// WriteStreamAtomicInRoot creates parent directories inside r, streams src into a temporary
// file created via r.OpenFile (O_EXCL|O_NOFOLLOW), fsyncs it, verifies parent anchoring and
// non-symlink target, and atomically renames it into place.
func WriteStreamAtomicInRoot(r *os.Root, rootDir, rel string, src io.Reader, perm os.FileMode) (string, int64, error) {
	rel = filepath.Clean(rel)
	if rel == "." || rel == "" || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return "", 0, fmt.Errorf("invalid root-relative file path %q", rel)
	}
	parentRel := filepath.Dir(rel)
	if err := MkdirAllInRoot(r, parentRel, 0755); err != nil {
		return "", 0, err
	}
	if info, err := r.Lstat(rel); err == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return "", 0, errors.New("refusing to write through symlink")
		}
		if info.IsDir() {
			return "", 0, errors.New("target path is a directory")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", 0, err
	}

	suffix, err := identity.RandomHex(8)
	if err != nil {
		return "", 0, err
	}
	tmpName := ".vorteo-tmp-" + suffix
	tmpRel := tmpName
	if parentRel != "." {
		tmpRel = filepath.Join(parentRel, tmpName)
	}
	tmp, err := r.OpenFile(tmpRel, os.O_CREATE|os.O_EXCL|os.O_WRONLY|syscall.O_NOFOLLOW, perm)
	if err != nil {
		return "", 0, err
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = r.Remove(tmpRel)
		}
	}()

	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, h), src)
	if err != nil {
		tmp.Close()
		return "", 0, err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return "", 0, err
	}
	if err := tmp.Close(); err != nil {
		return "", 0, err
	}

	// Verify parent directory identity still matches the root-anchored directory before rename.
	pRootInfo, err := r.Lstat(parentRel)
	if err != nil {
		return "", 0, err
	}
	absParent := rootDir
	if parentRel != "." {
		absParent = filepath.Join(rootDir, parentRel)
	}
	pOSInfo, err := os.Lstat(absParent)
	if err != nil || !os.SameFile(pRootInfo, pOSInfo) {
		return "", 0, errors.New("parent directory identity changed during write")
	}
	if info, err := r.Lstat(rel); err == nil && info.Mode()&os.ModeSymlink != 0 {
		return "", 0, errors.New("target became symlink during write")
	}
	if err := os.Rename(filepath.Join(rootDir, tmpRel), filepath.Join(rootDir, rel)); err != nil {
		return "", 0, err
	}
	cleanup = false
	return hex.EncodeToString(h.Sum(nil)), n, nil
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
// Dangling symlinks are explicitly rejected instead of silently popped.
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
		// Reject dangling symlinks: EvalSymlinks returns ErrNotExist when a symlink's
		// target does not exist, whereas Lstat succeeds and reveals ModeSymlink.
		if linfo, lerr := os.Lstat(cur); lerr == nil && linfo.Mode()&os.ModeSymlink != 0 {
			return "", fmt.Errorf("dangling symlink rejected: %q", cur)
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
