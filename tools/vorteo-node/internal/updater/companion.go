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
	"runtime"
	"strconv"
	"strings"
	"time"
)

const (
	maxCompanionArchiveBytes  int64 = 64 << 20  // 64 MiB download cap
	maxCompanionUnpackedBytes int64 = 128 << 20 // 128 MiB unpacked cap
	maxCompanionFileCount     int   = 256       // tar bomb file cap
	companionDownloadTimeout        = 20 * time.Second
)

// CompanionSyncRecord persists the latest non-fatal companion sync attempt (macOS menu bar / Linux tray).
type CompanionSyncRecord struct {
	AttemptID     string `json:"attemptId,omitempty"`
	TargetVersion string `json:"targetVersion,omitempty"`
	State         string `json:"state"` // "updated" | "restored" | "skipped" | "unchanged" | "failed"
	Note          string `json:"note,omitempty"`
	UpdatedAt     int64  `json:"updatedAt"`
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

// CompanionLivePaths returns (livePath, previousPath, expectedTopEntry, processName) for the given OS.
func CompanionLivePaths(goos, stateDir, homeDir string) (livePath, prevPath, topEntry, procName string) {
	switch goos {
	case "darwin":
		appsDir := filepath.Join(homeDir, "Applications")
		return filepath.Join(appsDir, "Vorteo Node.app"),
			filepath.Join(appsDir, ".Vorteo Node.app.previous"),
			"Vorteo Node.app",
			"VorteoNodeMenuBar"
	case "linux":
		trayDir := filepath.Join(stateDir, "tray")
		return filepath.Join(trayDir, "vorteo-node-tray"),
			filepath.Join(trayDir, ".vorteo-node-tray.previous"),
			"vorteo-node-tray",
			"vorteo-node-tray"
	default:
		return "", "", "", ""
	}
}

// companionExecutable is the file whose hash identifies an installed companion build.
func companionExecutable(goos, livePath string) string {
	if goos == "darwin" {
		return filepath.Join(livePath, "Contents", "MacOS", "VorteoNodeMenuBar")
	}
	return livePath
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

// CompanionManaged reports whether the installed companion is the one a release put there: the
// installer and each update record the hash of its executable. An app the owner built locally,
// or built from source by the installer, does not match and is never replaced by an update.
func CompanionManaged(goos, stateDir, homeDir string) bool {
	livePath, _, _, _ := CompanionLivePaths(goos, stateDir, homeDir)
	if livePath == "" {
		return false
	}
	raw, err := os.ReadFile(companionManagedPath(stateDir))
	if err != nil {
		return false
	}
	var rec companionManagedRecord
	if json.Unmarshal(raw, &rec) != nil || len(rec.ExecutableSHA256) != 64 {
		return false
	}
	actual, err := fileSHA256(companionExecutable(goos, livePath))
	return err == nil && strings.EqualFold(actual, rec.ExecutableSHA256)
}

func recordCompanionManaged(goos, stateDir, livePath string) {
	sum, err := fileSHA256(companionExecutable(goos, livePath))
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

// CompanionInstalled reports whether the user has an existing companion app installed.
// Updates must never install a companion onto a machine that opted out (--no-menu-bar / --no-tray).
func CompanionInstalled(goos, stateDir, homeDir string) bool {
	livePath, _, _, _ := CompanionLivePaths(goos, stateDir, homeDir)
	if livePath == "" {
		return false
	}
	_, err := os.Stat(livePath)
	return err == nil
}

// StagedCompanionPath returns where a staged companion for version lives inside stateDir.
func StagedCompanionPath(goos, stateDir, version string) string {
	_, _, topEntry, _ := CompanionLivePaths(goos, stateDir, "")
	if topEntry == "" {
		return ""
	}
	return filepath.Join(stateDir, "releases", version, "companion", topEntry)
}

// StageCompanionFromManifest downloads, SHA-256 verifies, and defensively unpacks the OS/arch
// companion archive into <stateDir>/releases/<ver>/companion/.
// It returns a non-fatal status/warning string and never fails or delays the daemon update beyond
// companionDownloadTimeout.
func StageCompanionFromManifest(
	ctx context.Context,
	goos, goarch, stateDir, homeDir string,
	payload ManifestPayload,
	client *http.Client,
) (stagedPath string, note string) {
	if !CompanionInstalled(goos, stateDir, homeDir) {
		return "", "companion app not installed; skipped"
	}
	if !CompanionManaged(goos, stateDir, homeDir) {
		return "", companionNotManagedNote
	}
	platform := goos + "/" + goarch
	art, ok := payload.CompanionArtifacts[platform]
	if !ok || strings.TrimSpace(art.URL) == "" {
		return "", "no prebuilt companion bundle in release; existing companion left unchanged"
	}
	if err := ValidateDownloadURL(art.URL); err != nil {
		return "", fmt.Sprintf("companion URL rejected: %v", err)
	}
	if len(strings.TrimSpace(art.SHA256)) != 64 {
		return "", "companion manifest missing valid sha256; skipped"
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
	limited := io.LimitReader(resp.Body, maxCompanionArchiveBytes+1)
	written, err := io.Copy(io.MultiWriter(tmpArchive, h), limited)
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
	actualHash := hex.EncodeToString(h.Sum(nil))
	if !strings.EqualFold(actualHash, strings.TrimSpace(art.SHA256)) {
		return "", fmt.Sprintf("companion sha256 mismatch: expected %s got %s", art.SHA256, actualHash)
	}

	_, _, expectedTop, _ := CompanionLivePaths(goos, stateDir, homeDir)
	companionRoot := filepath.Join(stateDir, "releases", payload.Version, "companion")
	stageTmp, err := os.MkdirTemp(filepath.Dir(companionRoot), ".companion-unpack-*")
	if err != nil {
		if err := os.MkdirAll(filepath.Dir(companionRoot), 0o700); err != nil {
			return "", fmt.Sprintf("companion stage mkdir failed: %v", err)
		}
		stageTmp, err = os.MkdirTemp(filepath.Dir(companionRoot), ".companion-unpack-*")
		if err != nil {
			return "", fmt.Sprintf("companion stage temp failed: %v", err)
		}
	}
	defer os.RemoveAll(stageTmp)

	if err := extractCompanionTarGzDefensively(tmpArchivePath, stageTmp, expectedTop); err != nil {
		return "", fmt.Sprintf("companion archive rejected: %v", err)
	}

	_ = os.RemoveAll(companionRoot)
	if err := os.Rename(stageTmp, companionRoot); err != nil {
		return "", fmt.Sprintf("companion stage commit failed: %v", err)
	}
	return filepath.Join(companionRoot, expectedTop), ""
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
type CompanionSwapHooks struct {
	IsRunning func(procName string) bool
	Stop      func(procName string)
	Launch    func(goos, livePath, stateDir string) error
	// LaunchWait bounds how long a relaunched companion has to appear (default 5 seconds).
	LaunchWait time.Duration
}

func defaultCompanionHooks() CompanionSwapHooks {
	uid := strconv.Itoa(os.Getuid())
	return CompanionSwapHooks{
		IsRunning: func(procName string) bool {
			if procName == "" {
				return false
			}
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			return exec.CommandContext(ctx, "pgrep", "-u", uid, "-x", procName).Run() == nil
		},
		Stop: func(procName string) {
			if procName == "" {
				return
			}
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			_ = exec.CommandContext(ctx, "pkill", "-u", uid, "-x", procName).Run()
			time.Sleep(250 * time.Millisecond)
		},
		Launch: func(goos, livePath, stateDir string) error {
			switch goos {
			case "darwin":
				return exec.Command("open", livePath).Start()
			case "linux":
				return exec.Command(livePath, "--state", stateDir).Start()
			default:
				return nil
			}
		},
	}
}

// atomicSwapPath moves livePath -> prevPath and replacementPath -> livePath.
// If the second rename fails, it restores prevPath -> livePath.
func atomicSwapPath(livePath, prevPath, replacementPath string) error {
	if _, err := os.Stat(replacementPath); err != nil {
		return err
	}
	_ = os.RemoveAll(prevPath)
	hadLive := false
	if _, err := os.Stat(livePath); err == nil {
		if err := os.Rename(livePath, prevPath); err != nil {
			return fmt.Errorf("preserve previous companion: %w", err)
		}
		hadLive = true
	}
	if err := os.Rename(replacementPath, livePath); err != nil {
		if hadLive {
			_ = os.Rename(prevPath, livePath)
		}
		return fmt.Errorf("install replacement companion: %w", err)
	}
	return nil
}

// ApplyStagedCompanion swaps the installed companion app for the one staged with a daemon
// release. It is called only after that daemon update is confirmed (the CLI's health check
// passed, or boot reconciliation recorded "applied"), never while an update is pending. Because
// the app is not touched before that point, a daemon rollback leaves the matching app in place
// and there is nothing to restore. It never returns an error: a companion problem is recorded
// and the daemon update stands.
func ApplyStagedCompanion(
	goos, stateDir, homeDir, version, attemptID string,
	hooks *CompanionSwapHooks,
) CompanionSyncRecord {
	if goos == "" {
		goos = runtime.GOOS
	}
	if prev := LoadCompanionSync(stateDir); attemptID != "" && prev != nil && prev.AttemptID == attemptID {
		return *prev
	}
	record := func(state, note string) CompanionSyncRecord {
		rec := CompanionSyncRecord{
			AttemptID:     attemptID,
			TargetVersion: version,
			State:         state,
			Note:          note,
			UpdatedAt:     time.Now().Unix(),
		}
		_ = SaveCompanionSync(stateDir, rec)
		return rec
	}
	livePath, prevPath, _, procName := CompanionLivePaths(goos, stateDir, homeDir)
	if livePath == "" {
		return record("skipped", "no companion app for this operating system")
	}
	// An update never installs a companion on a machine that does not have one.
	if !CompanionInstalled(goos, stateDir, homeDir) {
		return record("skipped", "companion app not installed on this machine")
	}
	// A locally built app is the owner's: an update leaves it alone.
	if !CompanionManaged(goos, stateDir, homeDir) {
		return record("skipped", companionNotManagedNote+"; it was left as it was")
	}
	staged := StagedCompanionPath(goos, stateDir, version)
	if _, err := os.Stat(staged); err != nil {
		note := readCompanionStageNote(stateDir, version)
		if note == "" {
			note = "no prebuilt companion in this release"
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
		h.LaunchWait = hooks.LaunchWait
	}
	// Relaunched only if it was running, as the same user (this process's).
	wasRunning := h.IsRunning(procName)
	if wasRunning {
		h.Stop(procName)
	}
	if err := atomicSwapPath(livePath, prevPath, staged); err != nil {
		if wasRunning {
			_ = h.Launch(goos, livePath, stateDir)
		}
		return record("failed", fmt.Sprintf("companion app could not be replaced (the Node update is unaffected): %v", err))
	}
	if wasRunning {
		// The new app must actually come up. If it does not, the previous bundle goes back and is
		// reopened, and the record says the app was not updated.
		launchErr := h.Launch(goos, livePath, stateDir)
		if launchErr == nil && !waitCompanionRunning(h, procName) {
			launchErr = errors.New("it did not stay running")
		}
		if launchErr != nil {
			h.Stop(procName)
			failed := livePath + ".failed"
			_ = os.RemoveAll(failed)
			restoreErr := os.Rename(livePath, failed)
			if restoreErr == nil {
				restoreErr = os.Rename(prevPath, livePath)
			}
			if restoreErr != nil {
				return record("failed", fmt.Sprintf("the new companion app would not open (%v) and the previous one could not be put back: %v", launchErr, restoreErr))
			}
			_ = os.RemoveAll(failed)
			_ = h.Launch(goos, livePath, stateDir)
			return record("failed", fmt.Sprintf("the new companion app would not open (%v); the previous one was put back (the Node update is unaffected)", launchErr))
		}
	}
	recordCompanionManaged(goos, stateDir, livePath)
	return record("updated", fmt.Sprintf("companion app updated to %s", version))
}

// waitCompanionRunning gives a relaunched companion a few seconds to appear.
func waitCompanionRunning(h CompanionSwapHooks, procName string) bool {
	wait := h.LaunchWait
	if wait <= 0 {
		wait = 5 * time.Second
	}
	deadline := time.Now().Add(wait)
	for {
		if h.IsRunning(procName) {
			return true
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
	homeDir, err := os.UserHomeDir()
	if err != nil {
		return
	}
	_, note := StageCompanionFromManifest(ctx, runtime.GOOS, runtime.GOARCH, stateDir, homeDir, payload, client)
	writeCompanionStageNote(stateDir, payload.Version, note)
}
