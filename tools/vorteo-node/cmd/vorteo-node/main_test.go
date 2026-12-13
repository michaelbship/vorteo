package main_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/fsops"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/profile"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/transfer"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/updater"
)

func buildTestBinary(t *testing.T, version string) string {
	t.Helper()
	outPath := filepath.Join(t.TempDir(), "vorteo-node")
	ldflags := fmt.Sprintf("-X github.com/terran-labs/vorteo/tools/vorteo-node/internal/daemon.BuildVersion=%s", version)
	cmd := exec.Command("go", "build", "-ldflags", ldflags, "-o", outPath, ".")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("go build failed: %v\n%s", err, string(out))
	}
	return outPath
}

func TestCLIManifestRoundTripUpdateApplyAndRollback(t *testing.T) {
	binV1 := buildTestBinary(t, "26.12.100-beta.1")
	binV2 := buildTestBinary(t, "26.12.101-beta.2")

	workDir := t.TempDir()
	stateDir := filepath.Join(workDir, "state")

	// Init state directory.
	if out, err := exec.Command(binV1, "init", "--state", stateDir, "--profile", "full-user", "--channel", "beta").CombinedOutput(); err != nil {
		t.Fatalf("init failed: %v\n%s", err, string(out))
	}
	// Seed current symlink pointing to binV1.
	currentLink := filepath.Join(stateDir, "current")
	if err := os.Symlink(binV1, currentLink); err != nil {
		t.Fatal(err)
	}

	// 1. manifest keygen
	keygenOut, err := exec.Command(binV1, "manifest", "keygen").CombinedOutput()
	if err != nil {
		t.Fatalf("manifest keygen failed: %v\n%s", err, string(keygenOut))
	}
	var keys struct {
		PublicKeyHex  string `json:"publicKeyHex"`
		PrivateKeyHex string `json:"privateKeyHex"`
	}
	if err := json.Unmarshal(keygenOut, &keys); err != nil {
		t.Fatalf("unmarshal keygen: %v", err)
	}

	v2Bytes, err := os.ReadFile(binV2)
	if err != nil {
		t.Fatal(err)
	}
	v2Sum := sha256.Sum256(v2Bytes)
	v2Digest := hex.EncodeToString(v2Sum[:])

	badBin := []byte("#!/bin/sh\nexit 42\n")
	badSum := sha256.Sum256(badBin)
	badDigest := hex.EncodeToString(badSum[:])

	var (
		srvMu        sync.RWMutex
		manifestGood []byte
		manifestBad  []byte
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v2":
			_, _ = w.Write(v2Bytes)
		case "/bad":
			_, _ = w.Write(badBin)
		case "/good.json":
			srvMu.RLock()
			b := manifestGood
			srvMu.RUnlock()
			_, _ = w.Write(b)
		case "/bad.json":
			srvMu.RLock()
			b := manifestBad
			srvMu.RUnlock()
			_, _ = w.Write(b)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	platformKey := runtime.GOOS + "/" + runtime.GOARCH
	signAndVerify := func(version, urlPath, digest string, size int64) []byte {
		artsPath := filepath.Join(workDir, "arts-"+version+".json")
		arts := map[string]updater.Artifact{
			platformKey: {URL: srv.URL + urlPath, SHA256: digest, Size: size},
		}
		rawArts, _ := json.Marshal(arts)
		if err := os.WriteFile(artsPath, rawArts, 0600); err != nil {
			t.Fatal(err)
		}
		signed, err := exec.Command(binV1, "manifest", "sign",
			"--key", keys.PrivateKeyHex,
			"--channel", "beta",
			"--version", version,
			"--artifacts", artsPath,
		).CombinedOutput()
		if err != nil {
			t.Fatalf("manifest sign failed: %v\n%s", err, string(signed))
		}
		manifestFile := filepath.Join(workDir, "manifest-"+version+".json")
		if err := os.WriteFile(manifestFile, signed, 0600); err != nil {
			t.Fatal(err)
		}
		// manifest verify MUST pass on the exact output of manifest sign!
		if vOut, err := exec.Command(binV1, "manifest", "verify", "--pub", keys.PublicKeyHex, "--manifest", manifestFile).CombinedOutput(); err != nil {
			t.Fatalf("manifest verify failed on freshly signed manifest: %v\n%s", err, string(vOut))
		}
		return signed
	}

	badSigned := signAndVerify("26.12.101-beta.1", "/bad", badDigest, int64(len(badBin)))
	goodSigned := signAndVerify("26.12.101-beta.2", "/v2", v2Digest, int64(len(v2Bytes)))
	srvMu.Lock()
	manifestBad = badSigned
	manifestGood = goodSigned
	srvMu.Unlock()

	// 2. update check works cleanly.
	chkOut, err := exec.Command(binV1, "update", "check", "--state", stateDir, "--manifest-url", srv.URL+"/good.json", "--pub", keys.PublicKeyHex).CombinedOutput()
	if err != nil {
		t.Fatalf("update check failed: %v\n%s", err, string(chkOut))
	}
	if !strings.Contains(string(chkOut), `"updateNeeded": true`) {
		t.Fatalf("expected updateNeeded=true, got: %s", string(chkOut))
	}

	// 3. update apply with bad binary MUST fail health check and auto-rollback to binV1!
	badCmd := exec.Command(binV1, "update", "apply",
		"--state", stateDir,
		"--manifest-url", srv.URL+"/bad.json",
		"--pub", keys.PublicKeyHex,
		"--rollback-ttl", "400ms",
	)
	if out, err := badCmd.CombinedOutput(); err == nil {
		t.Fatalf("expected update apply of broken binary to fail and roll back, got output:\n%s", string(out))
	}
	targetAfterBad, _ := os.Readlink(currentLink)
	if targetAfterBad != binV1 {
		t.Fatalf("expected current symlink rolled back to %s, got %s", binV1, targetAfterBad)
	}

	// 4. update apply with valid v2 binary passes `<current> version` health check and commits!
	goodOut, err := exec.Command(binV1, "update", "apply",
		"--state", stateDir,
		"--manifest-url", srv.URL+"/good.json",
		"--pub", keys.PublicKeyHex,
		"--rollback-ttl", "2s",
	).CombinedOutput()
	if err != nil {
		t.Fatalf("update apply of valid v2 failed: %v\n%s", err, string(goodOut))
	}
	targetAfterGood, _ := os.Readlink(currentLink)
	if !strings.Contains(targetAfterGood, "26.12.101-beta.2") {
		t.Fatalf("expected current symlink updated to v2, got %s", targetAfterGood)
	}
}

func TestCLIDoctorLinkNonceReplayAndFSHelperSubcommand(t *testing.T) {
	bin := buildTestBinary(t, "26.12.100-beta.1")
	workDir := t.TempDir()
	stateDir := filepath.Join(workDir, "state")

	longSock := ""
	if runtime.GOOS == "darwin" {
		longSock = filepath.Join(workDir, strings.Repeat("p", 102)+".sock")
	}
	initArgs := []string{"init", "--state", stateDir, "--profile", "full-user"}
	if longSock != "" {
		initArgs = append(initArgs, "--pressure-socket", longSock)
	}
	if out, err := exec.Command(bin, initArgs...).CombinedOutput(); err != nil {
		t.Fatalf("init failed: %v\n%s", err, string(out))
	}

	// Loosen node.key permissions to verify doctor warns.
	if err := os.Chmod(filepath.Join(stateDir, "node.key"), 0644); err != nil {
		t.Fatal(err)
	}
	docOut, err := exec.Command(bin, "doctor", "--state", stateDir).CombinedOutput()
	if err != nil {
		t.Fatalf("doctor failed: %v\n%s", err, string(docOut))
	}
	docStr := string(docOut)
	if strings.Contains(docStr, `\u003c`) {
		t.Fatalf("expected SetEscapeHTML(false) in doctor output, got:\n%s", docStr)
	}
	if !strings.Contains(docStr, "node.key permissions") {
		t.Fatalf("expected doctor warning for loose node.key permissions, got:\n%s", docStr)
	}
	if runtime.GOOS == "darwin" && !strings.Contains(docStr, "104-byte") {
		t.Fatalf("expected doctor warning for macOS pressure socket path length, got:\n%s", docStr)
	}

	// Link pairing token once -> succeeds; replay exact same token -> rejected!
	hostPEM, _, hostFP, err := identity.GenerateSelfSignedCert("Host-CLI")
	if err != nil {
		t.Fatal(err)
	}
	tokStr, err := protocol.EncodePairingToken(protocol.PairingToken{
		HostID:          "srv_cli",
		HostLabel:       "CLI Host",
		HostFingerprint: hostFP,
		HostCertPEM:     string(hostPEM),
		Nonce:           "unique-cli-nonce-1",
		ExpiresAt:       time.Now().Add(10 * time.Minute).Unix(),
		Direction:       "inbound",
	})
	if err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command(bin, "link", tokStr, "--state", stateDir).CombinedOutput(); err != nil {
		t.Fatalf("first link failed: %v\n%s", err, string(out))
	}
	if out, err := exec.Command(bin, "link", tokStr, "--state", stateDir).CombinedOutput(); err == nil {
		t.Fatalf("expected second link (nonce replay) to fail, got:\n%s", string(out))
	}

	// End-to-end `_fs-helper` subprocess test without root!
	jail := filepath.Join(workDir, "jail")
	_ = os.MkdirAll(jail, 0700)
	access := profile.AccessContext{
		Profile:      protocol.ProfileScopedUser,
		AllowedRoots: []string{jail},
		DefaultRoot:  jail,
		Peer: identity.PeerGrant{
			HostID:       "h1",
			Tenant:       "t1",
			Capabilities: []protocol.Capability{protocol.CapFSRead, protocol.CapFSWrite, protocol.CapTransfer},
		},
	}

	fsPayload, _ := json.Marshal(fsops.HelperRequest{
		Access: access,
		Request: protocol.FSRequest{
			Action:  "write",
			Path:    filepath.Join(jail, "via-bin.txt"),
			Content: "subprocess-helper-ok",
		},
	})
	cmdFS := exec.Command(bin, "_fs-helper", "fs")
	cmdFS.Stdin = bytes.NewReader(fsPayload)
	fsOut, err := cmdFS.CombinedOutput()
	if err != nil {
		t.Fatalf("_fs-helper fs failed: %v\n%s", err, string(fsOut))
	}
	var fsResp fsops.HelperResponse
	if err := json.Unmarshal(fsOut, &fsResp); err != nil || fsResp.Error != "" {
		t.Fatalf("unexpected _fs-helper fs response: %+v err=%v", fsResp, err)
	}

	// End-to-end `_fs-helper transfer-push-publish` via compiled binary.
	data := []byte("published-by-subprocess")
	sum := sha256.Sum256(data)
	digest := hex.EncodeToString(sum[:])
	hdr, _ := json.Marshal(transfer.PushPublishRequest{
		Access:         access,
		TargetPath:     filepath.Join(jail, "pub.bin"),
		ExpectedSHA256: digest,
		ExpectedSize:   int64(len(data)),
	})
	var pubIn bytes.Buffer
	pubIn.Write(hdr)
	pubIn.WriteByte('\n')
	pubIn.Write(data)
	cmdPub := exec.Command(bin, "_fs-helper", "transfer-push-publish")
	cmdPub.Stdin = &pubIn
	pubOut, err := cmdPub.CombinedOutput()
	if err != nil {
		t.Fatalf("_fs-helper transfer-push-publish failed: %v\n%s", err, string(pubOut))
	}
	var pubResp transfer.PushPublishResponse
	if err := json.Unmarshal(pubOut, &pubResp); err != nil || pubResp.Error != "" {
		t.Fatalf("unexpected push-publish response: %+v err=%v", pubResp, err)
	}
	gotPub, err := os.ReadFile(filepath.Join(jail, "pub.bin"))
	if err != nil || !bytes.Equal(gotPub, data) {
		t.Fatalf("unexpected published content: %q err=%v", string(gotPub), err)
	}
}
