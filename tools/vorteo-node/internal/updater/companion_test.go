package updater

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

func buildTestTarGz(t *testing.T, entries []struct {
	name     string
	body     string
	typeflag byte
	linkname string
	mode     int64
}) ([]byte, string) {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for _, e := range entries {
		tf := e.typeflag
		if tf == 0 {
			tf = tar.TypeReg
		}
		mode := e.mode
		if mode == 0 {
			mode = 0o755
		}
		hdr := &tar.Header{
			Name:     e.name,
			Mode:     mode,
			Size:     int64(len(e.body)),
			Typeflag: tf,
			Linkname: e.linkname,
		}
		if tf == tar.TypeDir || tf == tar.TypeSymlink || tf == tar.TypeLink {
			hdr.Size = 0
		}
		if err := tw.WriteHeader(hdr); err != nil {
			t.Fatalf("write tar header: %v", err)
		}
		if tf == tar.TypeReg {
			if _, err := tw.Write([]byte(e.body)); err != nil {
				t.Fatalf("write tar body: %v", err)
			}
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatalf("close tar: %v", err)
	}
	if err := gz.Close(); err != nil {
		t.Fatalf("close gzip: %v", err)
	}
	raw := buf.Bytes()
	sum := sha256.Sum256(raw)
	return raw, hex.EncodeToString(sum[:])
}

func TestManifestWithCompanionArtifactsVerifiesOnLegacyVerifier(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	payload := ManifestPayload{
		Channel:     "beta",
		Version:     "26.12.15-beta.1",
		WireVersion: 1,
		PublishedAt: 1797300000,
		Artifacts: map[string]Artifact{
			"darwin/arm64": {URL: "https://example.com/bin", SHA256: strings.Repeat("a", 64), Size: 100},
		},
		CompanionArtifacts: map[string]Artifact{
			"darwin/arm64": {URL: "https://example.com/app.tar.gz", SHA256: strings.Repeat("b", 64), Size: 200},
		},
	}
	sm, err := SignManifest(payload, priv)
	if err != nil {
		t.Fatalf("SignManifest: %v", err)
	}

	// Verify raw signature using a legacy struct that does not know about companionArtifacts.
	sig, err := base64.StdEncoding.DecodeString(sm.Signature)
	if err != nil {
		t.Fatalf("decode sig: %v", err)
	}
	if !ed25519.Verify(pub, domainBytes(sm.Payload), sig) {
		t.Fatalf("legacy raw-bytes Ed25519 verification failed")
	}
	var legacy struct {
		Channel   string              `json:"channel"`
		Version   string              `json:"version"`
		Artifacts map[string]Artifact `json:"artifacts"`
	}
	if err := json.Unmarshal(sm.Payload, &legacy); err != nil {
		t.Fatalf("legacy unmarshal failed: %v", err)
	}
	if legacy.Version != payload.Version {
		t.Fatalf("legacy version mismatch: %q", legacy.Version)
	}

	verified, err := VerifyManifest(sm, pub)
	if err != nil {
		t.Fatalf("VerifyManifest: %v", err)
	}
	if verified.CompanionArtifacts["darwin/arm64"].SHA256 != strings.Repeat("b", 64) {
		t.Fatalf("companion artifact not preserved after VerifyManifest")
	}
}

func TestDefensiveTarGzUnpackRejectsUnsafeArchives(t *testing.T) {
	cases := []struct {
		name    string
		entries []struct {
			name     string
			body     string
			typeflag byte
			linkname string
			mode     int64
		}
		wantErr string
	}{
		{
			name: "absolute path",
			entries: []struct {
				name, body string
				typeflag   byte
				linkname   string
				mode       int64
			}{{name: "/etc/passwd", body: "x"}},
			wantErr: "absolute path",
		},
		{
			name: "dotdot traversal",
			entries: []struct {
				name, body string
				typeflag   byte
				linkname   string
				mode       int64
			}{{name: "Vorteo Node.app/../../escape", body: "x"}},
			wantErr: "unsafe path segment",
		},
		{
			name: "symlink",
			entries: []struct {
				name, body string
				typeflag   byte
				linkname   string
				mode       int64
			}{{name: "Vorteo Node.app/Contents/link", typeflag: tar.TypeSymlink, linkname: "/etc/passwd"}},
			wantErr: "disallowed tar entry type",
		},
		{
			name: "wrong top-level",
			entries: []struct {
				name, body string
				typeflag   byte
				linkname   string
				mode       int64
			}{{name: "Other.app/bin", body: "x"}},
			wantErr: "unexpected top-level",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			raw, _ := buildTestTarGz(t, tc.entries)
			dir := t.TempDir()
			arch := filepath.Join(dir, "bad.tar.gz")
			if err := os.WriteFile(arch, raw, 0o600); err != nil {
				t.Fatal(err)
			}
			err := extractCompanionTarGzDefensively(arch, filepath.Join(dir, "out"), "Vorteo Node.app")
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("expected error containing %q, got %v", tc.wantErr, err)
			}
		})
	}
}

func TestStageAndApplyCompanionSkipsWhenNotInstalledAndSwapsOnlyOnce(t *testing.T) {
	raw, sum := buildTestTarGz(t, []struct {
		name     string
		body     string
		typeflag byte
		linkname string
		mode     int64
	}{
		{name: "Vorteo Node.app/Contents/MacOS/VorteoNodeMenuBar", body: "new-binary-v2"},
		{name: "Vorteo Node.app/Contents/Info.plist", body: "<plist>v2</plist>"},
	})
	raw3, sum3 := buildTestTarGz(t, []struct {
		name     string
		body     string
		typeflag byte
		linkname string
		mode     int64
	}{
		{name: "Vorteo Node.app/Contents/MacOS/VorteoNodeMenuBar", body: "new-binary-v3"},
	})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "v3") {
			_, _ = w.Write(raw3)
			return
		}
		_, _ = w.Write(raw)
	}))
	defer srv.Close()

	stateDir := t.TempDir()
	homeDir := t.TempDir()
	payload := ManifestPayload{
		Channel:     "beta",
		Version:     "26.12.16",
		WireVersion: 1,
		CompanionArtifacts: map[string]Artifact{
			"darwin/arm64": {URL: srv.URL + "/menubar.tar.gz", SHA256: sum, Size: int64(len(raw))},
		},
	}

	// 1. When companion is NOT installed (--no-menu-bar), stage and sync both skip cleanly.
	staged, note := StageCompanionFromManifest(context.Background(), "darwin", "arm64", stateDir, homeDir, payload, srv.Client())
	if staged != "" || !strings.Contains(note, "not installed") {
		t.Fatalf("expected skip when not installed, got staged=%q note=%q", staged, note)
	}
	rec := ApplyStagedCompanion("darwin", stateDir, homeDir, "26.12.16", "att-0", nil)
	if rec.State != "skipped" {
		t.Fatalf("expected skipped sync record, got %+v", rec)
	}

	// 2. Install existing v1 app bundle, stage v2, and confirm atomic swap + relaunch only when running.
	liveApp := filepath.Join(homeDir, "Applications", "Vorteo Node.app")
	if err := os.MkdirAll(filepath.Join(liveApp, "Contents", "MacOS"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(liveApp, "Contents", "MacOS", "VorteoNodeMenuBar"), []byte("old-binary-v1"), 0o755); err != nil {
		t.Fatal(err)
	}

	// An app that did not come from a release (the owner's local build) is never replaced.
	staged, note = StageCompanionFromManifest(context.Background(), "darwin", "arm64", stateDir, homeDir, payload, srv.Client())
	if staged != "" || !strings.Contains(note, "did not come from a release") {
		t.Fatalf("expected a local build to be left alone, got staged=%q note=%q", staged, note)
	}
	if rec := ApplyStagedCompanion("darwin", stateDir, homeDir, "26.12.16", "att-local", nil); rec.State != "skipped" {
		t.Fatalf("expected a local build to be skipped, got %+v", rec)
	}
	if got, _ := os.ReadFile(filepath.Join(liveApp, "Contents", "MacOS", "VorteoNodeMenuBar")); string(got) != "old-binary-v1" {
		t.Fatalf("a local build was modified: %q", string(got))
	}
	// The installer records the app it put there; from then on updates manage it.
	recordCompanionManaged(stateDir, liveApp)

	staged, note = StageCompanionFromManifest(context.Background(), "darwin", "arm64", stateDir, homeDir, payload, srv.Client())
	if staged == "" || note != "" {
		t.Fatalf("expected clean staging, got staged=%q note=%q", staged, note)
	}

	var stopped, launched int
	hooks := &CompanionSwapHooks{
		IsRunning:    func(string) bool { return true },
		Stop:         func(string) { stopped++ },
		Launch:       func(string) error { launched++; return nil },
		LaunchSettle: 10 * time.Millisecond,
	}
	rec = ApplyStagedCompanion("darwin", stateDir, homeDir, "26.12.16", "att-1", hooks)
	if rec.State != "updated" || stopped != 1 || launched != 1 {
		t.Fatalf("unexpected update sync: rec=%+v stopped=%d launched=%d", rec, stopped, launched)
	}
	got, err := os.ReadFile(filepath.Join(liveApp, "Contents", "MacOS", "VorteoNodeMenuBar"))
	if err != nil || string(got) != "new-binary-v2" {
		t.Fatalf("expected v2 binary after swap, got %q err=%v", string(got), err)
	}

	// Idempotent replay on same AttemptID does not re-swap or relaunch.
	recAgain := ApplyStagedCompanion("darwin", stateDir, homeDir, "26.12.16", "att-1", hooks)
	if recAgain.State != "updated" || launched != 1 {
		t.Fatalf("expected idempotent replay, got rec=%+v launched=%d", recAgain, launched)
	}

	// 3. Once the new app is confirmed running the replaced bundle is removed, and a release
	// with nothing staged leaves the installed app alone and says so.
	if _, err := os.Stat(filepath.Join(homeDir, "Applications", ".Vorteo Node.app.previous")); err == nil {
		t.Fatalf("the replaced app should be removed once the new one is confirmed running")
	}
	recNone := ApplyStagedCompanion("darwin", stateDir, homeDir, "26.12.17", "att-2", hooks)
	if recNone.State != "unchanged" || launched != 1 {
		t.Fatalf("expected unchanged with nothing staged, got rec=%+v launched=%d", recNone, launched)
	}

	// 4. A new app that will not stay running is taken back out: the previous bundle returns
	// and is reopened, and the record says the app was not updated.
	payload3 := ManifestPayload{
		Channel:     "beta",
		Version:     "26.12.18",
		WireVersion: 1,
		CompanionArtifacts: map[string]Artifact{
			"darwin/arm64": {URL: srv.URL + "/v3/menubar.tar.gz", SHA256: sum3, Size: int64(len(raw3))},
		},
	}
	if staged, note := StageCompanionFromManifest(context.Background(), "darwin", "arm64", stateDir, homeDir, payload3, srv.Client()); staged == "" || note != "" {
		t.Fatalf("expected clean staging of v3, got staged=%q note=%q", staged, note)
	}
	relaunched, seenAfterLaunch := 0, 0
	dead := &CompanionSwapHooks{
		// Running before the swap. After the new app is launched it is seen once, for an
		// instant, and then it is gone: starting and exiting at once is not having opened.
		IsRunning: func(string) bool {
			if relaunched == 0 {
				return true
			}
			seenAfterLaunch++
			return seenAfterLaunch == 1
		},
		Stop:         func(string) {},
		Launch:       func(string) error { relaunched++; return nil },
		LaunchWait:   700 * time.Millisecond,
		LaunchSettle: 300 * time.Millisecond,
	}
	recDead := ApplyStagedCompanion("darwin", stateDir, homeDir, "26.12.18", "att-3", dead)
	if recDead.State != "failed" || relaunched != 2 {
		t.Fatalf("expected the failed app to be backed out and the old one reopened, got rec=%+v launches=%d", recDead, relaunched)
	}
	if got, _ := os.ReadFile(filepath.Join(liveApp, "Contents", "MacOS", "VorteoNodeMenuBar")); string(got) != "new-binary-v2" {
		t.Fatalf("expected the previous app back in place, got %q", string(got))
	}
	// The same attempt coming round again (the next daemon start) tries once more, in case the
	// failure was passing; this time the app comes up. A third time is a no-op.
	retryLaunches := 0
	alive := &CompanionSwapHooks{
		IsRunning:    func(string) bool { return true },
		Stop:         func(string) {},
		Launch:       func(string) error { retryLaunches++; return nil },
		LaunchSettle: 10 * time.Millisecond,
	}
	recRetry := ApplyStagedCompanion("darwin", stateDir, homeDir, "26.12.18", "att-3", alive)
	if recRetry.State != "updated" || !recRetry.Retried || retryLaunches != 1 {
		t.Fatalf("expected one retry to succeed, got rec=%+v launches=%d", recRetry, retryLaunches)
	}
	if got, _ := os.ReadFile(filepath.Join(liveApp, "Contents", "MacOS", "VorteoNodeMenuBar")); string(got) != "new-binary-v3" {
		t.Fatalf("expected v3 after the retry, got %q", string(got))
	}
	if ApplyStagedCompanion("darwin", stateDir, homeDir, "26.12.18", "att-3", alive); retryLaunches != 1 {
		t.Fatalf("an attempt already handled must not swap again")
	}

	// 5. The signed size is enforced, and Linux is out of scope for now: nothing staged or
	// touched there even with an archive in the manifest.
	wrongSize := payload3
	wrongSize.Version = "26.12.19"
	wrongSize.CompanionArtifacts = map[string]Artifact{
		"darwin/arm64": {URL: srv.URL + "/v3/menubar.tar.gz", SHA256: sum3, Size: int64(len(raw3)) + 1},
		"linux/arm64":  {URL: srv.URL + "/v3/menubar.tar.gz", SHA256: sum3, Size: int64(len(raw3))},
	}
	if staged, note := StageCompanionFromManifest(context.Background(), "darwin", "arm64", stateDir, homeDir, wrongSize, srv.Client()); staged != "" || !strings.Contains(note, "size mismatch") {
		t.Fatalf("expected a size mismatch to be refused, got staged=%q note=%q", staged, note)
	}
	if staged, _ := StageCompanionFromManifest(context.Background(), "linux", "arm64", stateDir, homeDir, wrongSize, srv.Client()); staged != "" {
		t.Fatalf("Linux companion updates are out of scope, got staged=%q", staged)
	}
	if rec := ApplyStagedCompanion("linux", stateDir, homeDir, "26.12.19", "att-linux", nil); rec.State != "skipped" {
		t.Fatalf("expected Linux to be skipped, got %+v", rec)
	}
}

// The running app is found by its executable path, in the resolved form too, and never by name.
func TestCompanionProcessPatternMatchesOnlyThisInstall(t *testing.T) {
	real := t.TempDir()
	exe := filepath.Join(real, "Vorteo Node.app", "Contents", "MacOS", "VorteoNodeMenuBar")
	if err := os.MkdirAll(filepath.Dir(exe), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(exe, []byte("x"), 0o755); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(t.TempDir(), "home")
	if err := os.Symlink(real, link); err != nil {
		t.Fatal(err)
	}
	viaLink := filepath.Join(link, "Vorteo Node.app", "Contents", "MacOS", "VorteoNodeMenuBar")
	resolved, err := filepath.EvalSymlinks(viaLink)
	if err != nil {
		t.Fatal(err)
	}
	re := regexp.MustCompile(companionProcessPattern(viaLink))
	for _, cmdline := range []string{viaLink, resolved, resolved + " -psn_0_1"} {
		if !re.MatchString(cmdline) {
			t.Fatalf("expected %q to match", cmdline)
		}
	}
	for _, cmdline := range []string{
		"/Users/someone/Applications/Vorteo Node.app/Contents/MacOS/VorteoNodeMenuBar",
		resolved + ".other",
		"/bin/sh " + resolved,
	} {
		if re.MatchString(cmdline) {
			t.Fatalf("expected %q not to match", cmdline)
		}
	}
}
