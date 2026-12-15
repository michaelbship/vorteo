package updater

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
)

// The companion is the macOS menu bar app. A Node update brings it along, under these rules:
//
//   - It is staged before the daemon swap (bounded, best effort) and installed only after the
//     daemon update is confirmed. Until then the installed app is untouched, so a daemon
//     rollback has nothing to restore.
//   - Nothing here returns an error to the update path. A companion problem is recorded in
//     last-companion-sync.json and the daemon update stands.
//   - Only an app a release put there is replaced (see CompanionManaged), and a machine with no
//     app never gets one.
//
// Linux has a tray, but an update does not replace it yet: restarting it needs the desktop
// session's environment, which the daemon's user service does not have. Rerun the installer
// with --tray to update it.

const (
	maxCompanionArchiveBytes  int64 = 64 << 20  // 64 MiB download cap
	maxCompanionUnpackedBytes int64 = 128 << 20 // 128 MiB unpacked cap
	maxCompanionFileCount     int   = 256       // tar bomb file cap
	companionDownloadTimeout        = 20 * time.Second
	// A menu bar app can be slow to appear on a busy machine, and nothing waits on it.
	companionLaunchWait = 30 * time.Second
	// ...and it must then stay running this long to count as opened.
	companionLaunchSettle = 3 * time.Second
)

// CompanionUpdateSupported reports whether an update replaces the companion on this OS.
func CompanionUpdateSupported(goos string) bool { return goos == "darwin" }

// CompanionSyncRecord persists the latest companion sync attempt.
type CompanionSyncRecord struct {
	AttemptID     string `json:"attemptId,omitempty"`
	TargetVersion string `json:"targetVersion,omitempty"`
	State         string `json:"state"` // "updated" | "skipped" | "unchanged" | "failed"
	Note          string `json:"note,omitempty"`
	// Retried is set once a failed swap has been tried again on a later start.
	Retried   bool  `json:"retried,omitempty"`
	UpdatedAt int64 `json:"updatedAt"`
}

func companionSyncPath(stateDir string) string {
	return filepath.Join(stateDir, "last-companion-sync.json")
}

// LoadCompanionSync reads the most recent companion sync record, returning nil if absent.
func LoadCompanionSync(stateDir string) *CompanionSyncRecord {
	raw, err := os.ReadFile(companionSyncPath(stateDir))
	if err != nil {
		return nil
	}
	var rec CompanionSyncRecord
	if err := json.Unmarshal(raw, &rec); err != nil {
		return nil
	}
	return &rec
}

// SaveCompanionSync atomically records the latest companion sync state.
func SaveCompanionSync(stateDir string, rec CompanionSyncRecord) error {
	raw, err := json.MarshalIndent(rec, "", "  ")
	if err != nil {
		return err
	}
	raw = append(raw, '\n')
	tmp := companionSyncPath(stateDir) + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, companionSyncPath(stateDir))
}

// CompanionLivePaths returns the installed app's path, where the replaced app is kept, and the
// single top-level entry its archive must contain. Empty where an update does not manage one.
func CompanionLivePaths(goos, stateDir, homeDir string) (livePath, prevPath, topEntry string) {
	if !CompanionUpdateSupported(goos) {
		return "", "", ""
	}
	appsDir := filepath.Join(homeDir, "Applications")
	return filepath.Join(appsDir, "Vorteo Node.app"),
		filepath.Join(appsDir, ".Vorteo Node.app.previous"),
		"Vorteo Node.app"
}

// companionExecutable is the file whose hash identifies an installed companion build, and whose
// path identifies its running process.
func companionExecutable(livePath string) string {
	return filepath.Join(livePath, "Contents", "MacOS", "VorteoNodeMenuBar")
}

// StagedCompanionPath is where a release's app waits: beside the installed app, so installing
// it is a rename within one directory (a state directory on another volume would make a rename
// from there fail).
func StagedCompanionPath(goos, stateDir, homeDir, version string) string {
	livePath, _, topEntry := CompanionLivePaths(goos, stateDir, homeDir)
	if livePath == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(livePath), "."+topEntry+".staged-"+version)
}

func companionManagedPath(stateDir string) string {
	return filepath.Join(stateDir, "companion-managed.json")
}

type companionManagedRecord struct {
	ExecutableSHA256 string `json:"executableSha256"`
}

func fileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// CompanionInstalled reports whether a companion app is installed. An update never installs
// one on a machine that has none (--no-menu-bar, or the app removed).
func CompanionInstalled(goos, stateDir, homeDir string) bool {
	livePath, _, _ := CompanionLivePaths(goos, stateDir, homeDir)
	if livePath == "" {
		return false
	}
	_, err := os.Stat(livePath)
	return err == nil
}

// CompanionManaged reports whether the installed companion is the one a release put there: the
// installer and each update record the hash of its executable. An app the owner built locally,
// or built from source by the installer, does not match and is never replaced by an update.
func CompanionManaged(goos, stateDir, homeDir string) bool {
	livePath, _, _ := CompanionLivePaths(goos, stateDir, homeDir)
	if livePath == "" {
		return false
	}
	raw, err := os.ReadFile(companionManagedPath(stateDir))
	if err != nil {
		return false
	}
	var rec companionManagedRecord
	if json.Unmarshal(raw, &rec) != nil || !protocol.DigestRE.MatchString(rec.ExecutableSHA256) {
		return false
	}
	actual, err := fileSHA256(companionExecutable(livePath))
	return err == nil && strings.EqualFold(actual, rec.ExecutableSHA256)
}

func recordCompanionManaged(stateDir, livePath string) {
	sum, err := fileSHA256(companionExecutable(livePath))
	if err != nil {
		return
	}
	raw, _ := json.Marshal(companionManagedRecord{ExecutableSHA256: sum})
	tmp := companionManagedPath(stateDir) + ".tmp"
	if os.WriteFile(tmp, append(raw, '\n'), 0o600) == nil {
		_ = os.Rename(tmp, companionManagedPath(stateDir))
	}
}

const companionNotManagedNote = "the installed companion app did not come from a release (for example a local build)"

// lockCompanion serializes staging and swapping across the daemon and the CLI: staging reads
// the installed app, and a swap moves it. It waits up to `wait`, then gives up (nil, false).
func lockCompanion(stateDir string, wait time.Duration) (*os.File, bool) {
	f, err := os.OpenFile(filepath.Join(stateDir, "companion.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, false
	}
	deadline := time.Now().Add(wait)
	for {
		err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if err == nil {
			return f, true
		}
		if !errors.Is(err, syscall.EINTR) && time.Now().After(deadline) {
			_ = f.Close()
			return nil, false
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func unlockCompanion(f *os.File) {
	if f != nil {
		_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
		_ = f.Close()
	}
}

// sweepCompanionLeftovers removes what an interrupted stage left behind, and staged apps for
// versions other than `keepVersion`.
func sweepCompanionLeftovers(goos, stateDir, homeDir, keepVersion string) {
	if matches, err := filepath.Glob(filepath.Join(stateDir, ".companion-archive-*")); err == nil {
		for _, m := range matches {
			_ = os.Remove(m)
		}
	}
	livePath, _, topEntry := CompanionLivePaths(goos, stateDir, homeDir)
	if livePath == "" {
		return
	}
	dir := filepath.Dir(livePath)
	for _, pattern := range []string{"." + topEntry + ".unpack-*", "." + topEntry + ".staged-*"} {
		matches, err := filepath.Glob(filepath.Join(dir, pattern))
		if err != nil {
			continue
		}
		for _, m := range matches {
			if keepVersion != "" && m == StagedCompanionPath(goos, stateDir, homeDir, keepVersion) {
				continue
			}
			_ = os.RemoveAll(m)
		}
	}
}

// StageCompanionFromManifest downloads the companion archive named in a verified manifest,
// checks its size and SHA-256 against the signed values, unpacks it defensively, and leaves it
// beside the installed app. It returns where it staged it, or a note saying why it did not.
// It never fails the daemon update and is bounded by companionDownloadTimeout.
func StageCompanionFromManifest(
	ctx context.Context,
	goos, goarch, stateDir, homeDir string,
	payload ManifestPayload,
	client *http.Client,
) (stagedPath string, note string) {
	if !CompanionUpdateSupported(goos) {
		return "", "an update does not replace the companion app on this operating system"
	}
	// A short wait: this runs inside a daemon update and must not hold it up.
	lock, ok := lockCompanion(stateDir, 5*time.Second)
	if !ok {
		return "", "another companion update was in progress"
	}
	defer unlockCompanion(lock)
	sweepCompanionLeftovers(goos, stateDir, homeDir, "")
	if !CompanionInstalled(goos, stateDir, homeDir) {
		return "", "companion app not installed; skipped"
	}
	if !CompanionManaged(goos, stateDir, homeDir) {
		return "", companionNotManagedNote
	}
	art, ok := payload.CompanionArtifacts[goos+"/"+goarch]
	if !ok || strings.TrimSpace(art.URL) == "" {
		return "", "no prebuilt companion app in this release"
	}
	if err := ValidateDownloadURL(art.URL); err != nil {
		return "", fmt.Sprintf("companion URL rejected: %v", err)
	}
	if !protocol.DigestRE.MatchString(art.SHA256) {
		return "", "the manifest's companion sha256 is not valid"
	}
	if art.Size < 0 || art.Size > maxCompanionArchiveBytes {
		return "", "the manifest's companion size is out of range"
	}
	if client == nil {
		client = &http.Client{Timeout: companionDownloadTimeout}
	}
	dlCtx, cancel := context.WithTimeout(ctx, companionDownloadTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(dlCtx, http.MethodGet, art.URL, nil)
	if err != nil {
		return "", fmt.Sprintf("companion request error: %v", err)
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Sprintf("companion download failed: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Sprintf("companion download HTTP %d", resp.StatusCode)
	}

	tmpArchive, err := os.CreateTemp(stateDir, ".companion-archive-*.tar.gz")
	if err != nil {
		return "", fmt.Sprintf("companion temp file error: %v", err)
	}
	tmpArchivePath := tmpArchive.Name()
	defer os.Remove(tmpArchivePath)

	h := sha256.New()
	written, err := io.Copy(io.MultiWriter(tmpArchive, h), io.LimitReader(resp.Body, maxCompanionArchiveBytes+1))
	closeErr := tmpArchive.Close()
	if err != nil {
		return "", fmt.Sprintf("companion download read failed: %v", err)
	}
	if closeErr != nil {
		return "", fmt.Sprintf("companion archive close failed: %v", closeErr)
	}
	if written > maxCompanionArchiveBytes {
		return "", fmt.Sprintf("companion archive exceeds %d MiB cap", maxCompanionArchiveBytes>>20)
	}
	if art.Size > 0 && written != art.Size {
		return "", fmt.Sprintf("companion size mismatch: the manifest says %d bytes, received %d", art.Size, written)
	}
	if actual := hex.EncodeToString(h.Sum(nil)); !strings.EqualFold(actual, art.SHA256) {
		return "", fmt.Sprintf("companion sha256 mismatch: expected %s got %s", art.SHA256, actual)
	}

	livePath, _, expectedTop := CompanionLivePaths(goos, stateDir, homeDir)
	staged := StagedCompanionPath(goos, stateDir, homeDir, payload.Version)
	unpackDir, err := os.MkdirTemp(filepath.Dir(livePath), "."+expectedTop+".unpack-*")
	if err != nil {
		return "", fmt.Sprintf("companion stage temp failed: %v", err)
	}
	defer os.RemoveAll(unpackDir)
	if err := extractCompanionTarGzDefensively(tmpArchivePath, unpackDir, expectedTop); err != nil {
		return "", fmt.Sprintf("companion archive rejected: %v", err)
	}
	_ = os.RemoveAll(staged)
	if err := os.Rename(filepath.Join(unpackDir, expectedTop), staged); err != nil {
		return "", fmt.Sprintf("companion stage commit failed: %v", err)
	}
	return staged, ""
}

// extractCompanionTarGzDefensively unpacks a verified .tar.gz archive while strictly enforcing:
// - no absolute paths, no ".." traversal, no drive letters
// - no symlinks, hardlinks, FIFOs, or device nodes
// - every entry must be under the single expectedTop root
// - total file count and unpacked byte caps
func extractCompanionTarGzDefensively(archivePath, destDir, expectedTop string) error {
	f, err := os.Open(archivePath)
	if err != nil {
		return err
	}
	defer f.Close()

	gz, err := gzip.NewReader(f)
	if err != nil {
		return fmt.Errorf("invalid gzip: %w", err)
	}
	defer gz.Close()

	tr := tar.NewReader(gz)
	destAbs, err := filepath.Abs(destDir)
	if err != nil {
		return err
	}

	var totalBytes int64
	var fileCount int
	var sawTop bool

	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return fmt.Errorf("invalid tar entry: %w", err)
		}
		fileCount++
		if fileCount > maxCompanionFileCount {
			return fmt.Errorf("archive exceeds %d entry limit", maxCompanionFileCount)
		}

		// Reject symlinks, hardlinks, devices, FIFOs.
		switch hdr.Typeflag {
		case tar.TypeDir, tar.TypeReg:
		case tar.TypeXHeader, tar.TypeXGlobalHeader:
			continue
		default:
			return fmt.Errorf("disallowed tar entry type %q for %q", hdr.Typeflag, hdr.Name)
		}

		rawName := hdr.Name
		if strings.HasPrefix(rawName, "/") || strings.HasPrefix(rawName, "\\") {
			return fmt.Errorf("absolute path rejected: %q", rawName)
		}
		// Strip harmless leading "./" before validating segments.
		trimmed := strings.TrimPrefix(rawName, "./")
		trimmed = strings.TrimSuffix(trimmed, "/")
		if trimmed == "" || trimmed == "." {
			continue
		}
		if strings.Contains(trimmed, "\\") {
			return fmt.Errorf("backslash path rejected: %q", rawName)
		}
		parts := strings.Split(trimmed, "/")
		for _, seg := range parts {
			if seg == "" || seg == "." || seg == ".." {
				return fmt.Errorf("unsafe path segment in %q", rawName)
			}
		}
		if parts[0] != expectedTop {
			return fmt.Errorf("unexpected top-level entry %q (expected %q)", parts[0], expectedTop)
		}
		sawTop = true

		target := filepath.Join(destAbs, filepath.FromSlash(trimmed))
		if target != destAbs && !strings.HasPrefix(target, destAbs+string(os.PathSeparator)) {
			return fmt.Errorf("path escapes destination: %q", rawName)
		}

		if hdr.Typeflag == tar.TypeDir {
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
			continue
		}

		if hdr.Size < 0 || totalBytes+hdr.Size > maxCompanionUnpackedBytes {
			return fmt.Errorf("unpacked size exceeds %d MiB cap", maxCompanionUnpackedBytes>>20)
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		mode := os.FileMode(hdr.Mode) & 0o755
		if mode&0o400 == 0 {
			mode |= 0o644
		}
		out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
		if err != nil {
			return err
		}
		n, copyErr := io.Copy(out, io.LimitReader(tr, maxCompanionUnpackedBytes-totalBytes+1))
		closeErr := out.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
		totalBytes += n
		if totalBytes > maxCompanionUnpackedBytes {
			return fmt.Errorf("unpacked size exceeds %d MiB cap", maxCompanionUnpackedBytes>>20)
		}
	}

	if !sawTop {
		return fmt.Errorf("archive missing expected top-level %q", expectedTop)
	}
	return nil
}

// CompanionSwapHooks allows deterministic unit testing of process detection, relaunch, and swap.
// IsRunning and Stop are given the installed companion's executable path.
type CompanionSwapHooks struct {
	IsRunning func(exePath string) bool
	Stop      func(exePath string)
	Launch    func(livePath string) error
	// LaunchWait bounds how long a relaunched companion has to appear, and LaunchSettle is how
	// long it must then stay running to count as opened.
	LaunchWait   time.Duration
	LaunchSettle time.Duration
}

// companionProcessPattern matches only a process started from this exact executable path, so a
// copy of the app running from anywhere else (a build the owner launched by hand, another
// install) is neither counted as "running" nor stopped.
//
// LaunchServices starts an app by its resolved path, so when the path contains a symlink (a
// home directory under one, for example) the process shows the resolved form: both are matched.
func companionProcessPattern(exePath string) string {
	alternatives := regexp.QuoteMeta(exePath)
	if resolved, err := filepath.EvalSymlinks(exePath); err == nil && resolved != exePath {
		alternatives += "|" + regexp.QuoteMeta(resolved)
	}
	return "^(" + alternatives + ")( |$)"
}

func defaultCompanionHooks() CompanionSwapHooks {
	uid := strconv.Itoa(os.Getuid())
	return CompanionSwapHooks{
		IsRunning: func(exePath string) bool {
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			return exec.CommandContext(ctx, "pgrep", "-u", uid, "-f", companionProcessPattern(exePath)).Run() == nil
		},
		Stop: func(exePath string) {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			_ = exec.CommandContext(ctx, "pkill", "-u", uid, "-f", companionProcessPattern(exePath)).Run()
			time.Sleep(250 * time.Millisecond)
		},
		// `open` hands the bundle to LaunchServices and returns; Run reaps it.
		Launch: func(livePath string) error {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			return exec.CommandContext(ctx, "/usr/bin/open", livePath).Run()
		},
		LaunchWait:   companionLaunchWait,
		LaunchSettle: companionLaunchSettle,
	}
}

// ApplyStagedCompanion swaps the installed companion app for the one staged with a daemon
// release. It is called only after that daemon update is confirmed (the CLI's health check
// passed, or boot reconciliation recorded "applied"), never while an update is pending. It
// never returns an error: a companion problem is recorded and the daemon update stands.
//
// An attempt is handled once. The exception is a swap that failed: it is tried once more when
// the same attempt comes round again (the next daemon start), in case the failure was passing.
func ApplyStagedCompanion(
	goos, stateDir, homeDir, version, attemptID string,
	hooks *CompanionSwapHooks,
) CompanionSyncRecord {
	if goos == "" {
		goos = runtime.GOOS
	}
	retrying := false
	if prev := LoadCompanionSync(stateDir); attemptID != "" && prev != nil && prev.AttemptID == attemptID {
		if prev.State != "failed" || prev.Retried {
			return *prev
		}
		retrying = true
	}
	record := func(state, note string) CompanionSyncRecord {
		rec := CompanionSyncRecord{
			AttemptID:     attemptID,
			TargetVersion: version,
			State:         state,
			Note:          note,
			Retried:       retrying,
			UpdatedAt:     time.Now().Unix(),
		}
		_ = SaveCompanionSync(stateDir, rec)
		return rec
	}
	if !CompanionUpdateSupported(goos) {
		return record("skipped", "an update does not replace the companion app on this operating system")
	}
	lock, ok := lockCompanion(stateDir, time.Minute)
	if !ok {
		return record("failed", "another companion update was in progress")
	}
	defer unlockCompanion(lock)

	livePath, prevPath, _ := CompanionLivePaths(goos, stateDir, homeDir)
	exePath := companionExecutable(livePath)
	// An update never installs a companion on a machine that does not have one.
	if !CompanionInstalled(goos, stateDir, homeDir) {
		return record("skipped", "companion app not installed on this machine")
	}
	// A locally built app is the owner's: an update leaves it alone.
	if !CompanionManaged(goos, stateDir, homeDir) {
		return record("skipped", companionNotManagedNote+"; it was left as it was")
	}
	staged := StagedCompanionPath(goos, stateDir, homeDir, version)
	if _, err := os.Stat(staged); err != nil {
		note := readCompanionStageNote(stateDir, version)
		if note == "" {
			note = "no prebuilt companion app in this release"
		}
		return record("unchanged", note+"; the installed companion app was left as it was")
	}

	h := defaultCompanionHooks()
	if hooks != nil {
		if hooks.IsRunning != nil {
			h.IsRunning = hooks.IsRunning
		}
		if hooks.Stop != nil {
			h.Stop = hooks.Stop
		}
		if hooks.Launch != nil {
			h.Launch = hooks.Launch
		}
		if hooks.LaunchWait > 0 {
			h.LaunchWait = hooks.LaunchWait
		}
		if hooks.LaunchSettle > 0 {
			h.LaunchSettle = hooks.LaunchSettle
		}
	}
	// Reopened only if it was running, as the same user (this process's).
	wasRunning := h.IsRunning(exePath)
	if wasRunning {
		h.Stop(exePath)
	}
	// Both renames stay inside the app's own directory.
	_ = os.RemoveAll(prevPath)
	if err := os.Rename(livePath, prevPath); err != nil {
		if wasRunning {
			_ = h.Launch(livePath)
		}
		return record("failed", fmt.Sprintf("companion app could not be replaced (the Node update is unaffected): %v", err))
	}
	if err := os.Rename(staged, livePath); err != nil {
		_ = os.Rename(prevPath, livePath)
		if wasRunning {
			_ = h.Launch(livePath)
		}
		return record("failed", fmt.Sprintf("companion app could not be replaced (the Node update is unaffected): %v", err))
	}
	if !wasRunning {
		// Nothing to judge the new app by, so the replaced one stays beside it for now.
		recordCompanionManaged(stateDir, livePath)
		return record("updated", fmt.Sprintf("companion app updated to %s", version))
	}
	// The new app must actually come up. If it does not, it goes back to where it was staged
	// (for one more try on a later start), the previous bundle is put back and reopened, and
	// the record says the app was not updated.
	launchErr := h.Launch(livePath)
	if launchErr == nil && !waitCompanionRunning(h, exePath) {
		launchErr = fmt.Errorf("it was not running %s after being opened", h.LaunchWait)
	}
	if launchErr != nil {
		h.Stop(exePath)
		restoreErr := os.Rename(livePath, staged)
		if restoreErr == nil {
			restoreErr = os.Rename(prevPath, livePath)
		}
		if restoreErr != nil {
			return record("failed", fmt.Sprintf("the new companion app would not open (%v) and the previous one could not be put back: %v", launchErr, restoreErr))
		}
		_ = h.Launch(livePath)
		return record("failed", fmt.Sprintf("the new companion app would not open (%v); the previous one was put back (the Node update is unaffected)", launchErr))
	}
	// Confirmed running: the replaced bundle is no longer needed.
	_ = os.RemoveAll(prevPath)
	recordCompanionManaged(stateDir, livePath)
	return record("updated", fmt.Sprintf("companion app updated to %s", version))
}

// waitCompanionRunning gives a relaunched companion time to appear, and then requires it to
// stay up: an app that starts and exits at once is seen running for an instant, which is not
// the same as having opened.
func waitCompanionRunning(h CompanionSwapHooks, exePath string) bool {
	deadline := time.Now().Add(h.LaunchWait)
	var upSince time.Time
	for {
		if h.IsRunning(exePath) {
			if upSince.IsZero() {
				upSince = time.Now()
			}
			if time.Since(upSince) >= h.LaunchSettle {
				return true
			}
		} else {
			upSince = time.Time{}
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(200 * time.Millisecond)
	}
}

func companionStageNotePath(stateDir, version string) string {
	return filepath.Join(stateDir, "releases", version, "companion-stage-note.txt")
}

// writeCompanionStageNote keeps the reason a companion was not staged, for the later status.
func writeCompanionStageNote(stateDir, version, note string) {
	path := companionStageNotePath(stateDir, version)
	if note == "" {
		_ = os.Remove(path)
		return
	}
	_ = os.WriteFile(path, []byte(note+"\n"), 0o600)
}

func readCompanionStageNote(stateDir, version string) string {
	raw, err := os.ReadFile(companionStageNotePath(stateDir, version))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(raw))
}

// StageCompanionBestEffort stages the companion for a verified manifest and records why when it
// could not. It cannot fail the daemon update and is bounded by companionDownloadTimeout.
func StageCompanionBestEffort(ctx context.Context, stateDir string, payload ManifestPayload, client *http.Client) {
	defer func() { _ = recover() }()
	if !CompanionUpdateSupported(runtime.GOOS) {
		return
	}
	homeDir, err := os.UserHomeDir()
	if err != nil {
		return
	}
	_, note := StageCompanionFromManifest(ctx, runtime.GOOS, runtime.GOARCH, stateDir, homeDir, payload, client)
	writeCompanionStageNote(stateDir, payload.Version, note)
}
