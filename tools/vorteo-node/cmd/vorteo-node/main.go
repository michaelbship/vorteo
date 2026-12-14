// Command vorteo-node runs the cross-platform Vorteo Execution Node daemon and CLI.
package main

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/audit"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/daemon"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/fsops"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/profile"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/sched"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/sys"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/transfer"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/updater"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintf(os.Stderr, "vorteo-node: %v\n", err)
		os.Exit(1)
	}
}

func defaultStateDir() string {
	if v := os.Getenv("VORTEO_NODE_STATE"); v != "" {
		return v
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".vorteo-node")
}

// reorderFlagsFirst allows POSIX-style `vorteo-node link <token> --state ...` flags after positionals.
func reorderFlagsFirst(args []string) []string {
	var flags, pos []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			pos = append(pos, args[i+1:]...)
			break
		}
		if strings.HasPrefix(a, "-") && len(a) > 1 {
			flags = append(flags, a)
			if !strings.Contains(a, "=") && i+1 < len(args) && !strings.HasPrefix(args[i+1], "-") {
				i++
				flags = append(flags, args[i])
			}
		} else {
			pos = append(pos, a)
		}
	}
	return append(flags, pos...)
}

func run(args []string) error {
	if len(args) == 0 {
		printUsage()
		return nil
	}
	switch args[0] {
	case "version":
		fmt.Printf("vorteo-node %s (%s/%s, wire v%d)\n", daemon.BuildVersion, runtime.GOOS, runtime.GOARCH, protocol.WireVersion)
		return nil
	case "init":
		return cmdInit(args[1:])
	case "link":
		return cmdLink(args[1:])
	case "unlink":
		return cmdUnlink(args[1:])
	case "peers":
		return cmdPeers(args[1:])
	case "serve":
		return cmdServe(args[1:])
	case "status":
		return cmdStatus(args[1:])
	case "doctor":
		return cmdDoctor(args[1:])
	case "service":
		return cmdService(args[1:])
	case "audit":
		return cmdAudit(args[1:])
	case "manifest":
		return cmdManifest(args[1:])
	case "update":
		return cmdUpdate(args[1:])
	case "_fs-helper":
		return cmdFSHelper(args[1:])
	case "-h", "--help", "help":
		printUsage()
		return nil
	default:
		return fmt.Errorf("unknown subcommand %q (run `vorteo-node help`)", args[0])
	}
}

func printUsage() {
	fmt.Println(`Usage: vorteo-node <command> [options]

  init       Initialize private state directory and ECDSA P-256 node identity
  link       Link this node to a Vorteo Host using a Settings pairing token
  unlink     Immediately revoke a linked Vorteo Host
  peers      List linked Vorteo Hosts and their local grants
  serve      Run the execution node daemon (inbound mTLS + outbound reverse-dial)
  status     Print local node identity, profile, telemetry, and audit head
  doctor     Check permissions, Tailscale key expiry, macOS TCC paths, and tools
  service    Generate a launchd plist (macOS) or systemd unit (Linux)
  audit      Verify an exported audit log against node cert and checkpoint
  manifest   Sign or verify Ed25519 release channel manifests (CI helper)
  update     Check or apply signed self-updates with automatic rollback
  version    Print version and wire protocol info`)
}

func cmdInit(args []string) error {
	fs := flag.NewFlagSet("init", flag.ContinueOnError)
	stateDir := fs.String("state", defaultStateDir(), "absolute private state directory")
	name := fs.String("name", "", "human-friendly node name")
	prof := fs.String("profile", string(protocol.ProfileFullUser), "execution profile: full-user | scoped-user | multi-tenant-system")
	listen := fs.String("listen", "0.0.0.0:9443", "inbound mTLS listen address (or 'none' for outbound-only)")
	auditMode := fs.String("audit-mode", string(protocol.AuditModeBuffered), "audit mode: buffered | strict")
	channel := fs.String("channel", "beta", "update channel: beta | stable")
	roots := fs.String("roots", "", "comma-separated allowed directory roots (required for scoped-user)")
	pressureSock := fs.String("pressure-socket", "", "optional Unix socket path for external pressure hook (e.g. oMLX)")
	minFreeDisk := fs.String("min-free-disk", "", "minimum OS free-disk safety floor (e.g. 20G, 60GiB; 0 disables)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	minFreeDiskBytes, err := sched.ParseByteSize(*minFreeDisk)
	if err != nil {
		return fmt.Errorf("invalid --min-free-disk: %w", err)
	}
	var rootList []string
	for _, r := range strings.Split(*roots, ",") {
		if t := strings.TrimSpace(r); t != "" {
			rootList = append(rootList, t)
		}
	}
	cfg := identity.Config{
		Name:             *name,
		Profile:          protocol.ExecutionProfile(*prof),
		AuditMode:        protocol.AuditMode(*auditMode),
		ListenAddr:       *listen,
		UpdateChannel:    *channel,
		AllowedRoots:     rootList,
		PressureSocket:   *pressureSock,
		MinFreeDiskBytes: minFreeDiskBytes,
	}
	if cfg.PressureSocket == "" {
		cfg.PressureSocket = filepath.Join(*stateDir, "pressure.sock")
	}
	if runtime.GOOS == "darwin" && len(cfg.PressureSocket) >= 100 {
		fmt.Fprintf(os.Stderr, "warning: pressure socket path %q (%d bytes) is near or exceeds macOS's 104-byte Unix socket limit; consider passing --pressure-socket with a shorter path\n",
			cfg.PressureSocket, len(cfg.PressureSocket))
	}
	store, err := identity.Init(*stateDir, cfg)
	if err != nil {
		return err
	}
	out := map[string]any{
		"nodeId":      store.Config().NodeID,
		"name":        store.Config().Name,
		"profile":     store.Config().Profile,
		"fingerprint": store.FP,
		"stateDir":    store.Root,
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(out)
}

func cmdLink(args []string) error {
	fs := flag.NewFlagSet("link", flag.ContinueOnError)
	stateDir := fs.String("state", defaultStateDir(), "node state directory")
	tenant := fs.String("tenant", "", "fair-share tenant identifier (defaults to hostId)")
	osUser := fs.String("os-user", "", "dedicated OS username (required for multi-tenant-system)")
	roots := fs.String("roots", "", "comma-separated allowed directory roots for this host")
	defaultRoot := fs.String("default-root", "", "default working directory for this host")
	caps := fs.String("capabilities", "", "comma-separated capabilities (defaults to profile-allowed set)")
	weight := fs.Float64("share-weight", 1.0, "relative DRF fair-share weight")
	maxStorage := fs.String("max-storage", "", "optional per-tenant soft storage quota (e.g. 100G, 250GiB; 0 = unlimited)")
	admin := fs.Bool("admin", false, "grant node administration capabilities (drain, audit:all)")
	if err := fs.Parse(reorderFlagsFirst(args)); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return errors.New("usage: vorteo-node link <pairing-token> [flags]")
	}
	maxStorageBytes, err := sched.ParseByteSize(*maxStorage)
	if err != nil {
		return fmt.Errorf("invalid --max-storage: %w", err)
	}
	tok, err := protocol.DecodePairingToken(fs.Arg(0), time.Now())
	if err != nil {
		return err
	}
	store, err := identity.Open(*stateDir)
	if err != nil {
		return err
	}
	var rootList []string
	for _, r := range strings.Split(*roots, ",") {
		if t := strings.TrimSpace(r); t != "" {
			rootList = append(rootList, t)
		}
	}
	capsSpec := *caps
	if strings.TrimSpace(capsSpec) == "" {
		switch store.Config().Profile {
		case protocol.ProfileScopedUser:
			capsSpec = "fs:read,fs:write,transfer,telemetry"
		case protocol.ProfileMultiTenantSystem:
			capsSpec = "exec,fs:read,fs:write,transfer,telemetry"
		default:
			capsSpec = "exec,fs:read,fs:write,transfer,telemetry,drain"
		}
	}
	var capList []protocol.Capability
	hasCap := func(target protocol.Capability) bool {
		for _, c := range capList {
			if c == target {
				return true
			}
		}
		return false
	}
	for _, c := range strings.Split(capsSpec, ",") {
		if t := strings.TrimSpace(c); t != "" {
			if store.Config().Profile == protocol.ProfileScopedUser && protocol.Capability(t) == protocol.CapExec {
				return errors.New("cannot grant capability \"exec\" under scoped-user profile; use full-user or multi-tenant-system")
			}
			capList = append(capList, protocol.Capability(t))
		}
	}
	if *admin {
		if !hasCap(protocol.CapDrain) {
			capList = append(capList, protocol.CapDrain)
		}
		if !hasCap(protocol.CapAuditAll) {
			capList = append(capList, protocol.CapAuditAll)
		}
	}
	grant := identity.PeerGrant{
		HostID:          tok.HostID,
		Label:           tok.HostLabel,
		Fingerprint:     tok.HostFingerprint,
		CertPEM:         tok.HostCertPEM,
		Endpoint:        tok.HostEndpoint,
		Direction:       tok.Direction,
		Tenant:          *tenant,
		OSUser:          *osUser,
		AllowedRoots:    rootList,
		DefaultRoot:     *defaultRoot,
		Capabilities:    capList,
		ShareWeight:     *weight,
		MaxStorageBytes: maxStorageBytes,
	}
	if grant.Direction == "" {
		grant.Direction = "inbound"
	}
	if _, err := profile.Resolve(store.Config(), grant); err != nil {
		return fmt.Errorf("invalid grant for profile %s: %w", store.Config().Profile, err)
	}
	if err := store.ConsumePairingNonce(tok.Nonce, tok.ExpiresAt, time.Now()); err != nil {
		return fmt.Errorf("pairing token rejected: %w", err)
	}
	if err := store.AddOrUpdatePeer(grant); err != nil {
		return err
	}
	certPEM, err := store.CertPEM()
	if err != nil {
		return err
	}
	out := map[string]any{
		"linked":          true,
		"hostId":          grant.HostID,
		"hostFingerprint": grant.Fingerprint,
		"nodeId":          store.Config().NodeID,
		"nodeFingerprint": store.FP,
		"nodeCertPem":     string(certPEM),
		"profile":         store.Config().Profile,
		"listenAddr":      store.Config().ListenAddr,
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(out)
}

func cmdUnlink(args []string) error {
	fs := flag.NewFlagSet("unlink", flag.ContinueOnError)
	stateDir := fs.String("state", defaultStateDir(), "node state directory")
	if err := fs.Parse(reorderFlagsFirst(args)); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return errors.New("usage: vorteo-node unlink <hostId|fingerprint>")
	}
	store, err := identity.Open(*stateDir)
	if err != nil {
		return err
	}
	revoked, err := store.RevokePeer(fs.Arg(0))
	if err != nil {
		return err
	}
	fmt.Printf("Revoked peer %s (%s)\n", revoked.HostID, revoked.Fingerprint[:12])
	return nil
}

func cmdPeers(args []string) error {
	fs := flag.NewFlagSet("peers", flag.ContinueOnError)
	stateDir := fs.String("state", defaultStateDir(), "node state directory")
	if err := fs.Parse(args); err != nil {
		return err
	}
	store, err := identity.Open(*stateDir)
	if err != nil {
		return err
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(store.Peers())
}

func cmdServe(args []string) error {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	stateDir := fs.String("state", defaultStateDir(), "node state directory")
	if err := fs.Parse(args); err != nil {
		return err
	}
	store, err := identity.Open(*stateDir)
	if err != nil {
		return err
	}
	d, err := daemon.New(store)
	if err != nil {
		return err
	}
	defer d.Close()

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	sighupCh := make(chan os.Signal, 1)
	signal.Notify(sighupCh, syscall.SIGHUP)
	defer signal.Stop(sighupCh)
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-sighupCh:
				if err := d.ReloadPeers(); err != nil {
					fmt.Fprintf(os.Stderr, "vorteo-node: SIGHUP peer reload failed: %v\n", err)
				} else {
					fmt.Fprintf(os.Stderr, "vorteo-node: reloaded peers.json (%d active peers)\n", len(store.ActivePeers()))
				}
			}
		}
	}()

	fmt.Fprintf(os.Stderr, "vorteo-node %s listening on %s (profile=%s, fp=%s)\n",
		daemon.BuildVersion, store.Config().ListenAddr, store.Config().Profile, store.FP[:16])
	return d.Serve(ctx)
}

func cmdStatus(args []string) error {
	fs := flag.NewFlagSet("status", flag.ContinueOnError)
	stateDir := fs.String("state", defaultStateDir(), "node state directory")
	if err := fs.Parse(args); err != nil {
		return err
	}
	store, err := identity.Open(*stateDir)
	if err != nil {
		return err
	}
	cfg := store.Config()
	tel := sys.CollectTelemetry(store.Root)
	out := map[string]any{
		"nodeId":       cfg.NodeID,
		"name":         cfg.Name,
		"version":      daemon.BuildVersion,
		"wireVersion":  protocol.WireVersion,
		"profile":      cfg.Profile,
		"auditMode":    cfg.AuditMode,
		"channel":      cfg.UpdateChannel,
		"fingerprint":  store.FP,
		"listenAddr":   cfg.ListenAddr,
		"activePeers":  len(store.ActivePeers()),
		"telemetry":    tel,
		"toolchains":   sys.ProbeToolchains(),
		"tailscaleKey": sys.ProbeTailscaleKey(),
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(out)
}

func normalizeLoopbackDialAddr(listenAddr string) (string, error) {
	addr := strings.TrimSpace(listenAddr)
	if addr == "" || addr == "none" {
		return "", errors.New("inbound listener is disabled (listenAddr is empty or none)")
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return "", fmt.Errorf("invalid listenAddr %q: %w", listenAddr, err)
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	return net.JoinHostPort(host, port), nil
}

func probeLiveHealth(store *identity.Store, timeout time.Duration) (*daemon.HealthResponse, error) {
	cfg := store.Config()
	dialAddr, err := normalizeLoopbackDialAddr(cfg.ListenAddr)
	if err != nil {
		return nil, err
	}
	certPEM, err := store.CertPEM()
	if err != nil {
		return nil, fmt.Errorf("read node certificate: %w", err)
	}
	tlsCfg, err := store.ClientTLSConfig(store.FP, certPEM)
	if err != nil {
		return nil, fmt.Errorf("build self-pinned TLS config: %w", err)
	}
	client := &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			TLSClientConfig: tlsCfg,
		},
	}
	defer client.CloseIdleConnections()
	resp, err := client.Get("https://" + dialAddr + "/v1/health")
	if err != nil {
		return nil, fmt.Errorf("dial live worker at %s: %w", dialAddr, err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	if err != nil {
		return nil, fmt.Errorf("read live health response: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("live health returned HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var health daemon.HealthResponse
	if err := json.Unmarshal(body, &health); err != nil {
		return nil, fmt.Errorf("decode live health JSON: %w", err)
	}
	if !health.OK {
		return nil, errors.New("live worker reported ok=false")
	}
	if health.NodeID != cfg.NodeID {
		return nil, fmt.Errorf("live worker nodeId mismatch (expected %s, got %s)", cfg.NodeID, health.NodeID)
	}
	if health.Fingerprint != store.FP {
		return nil, fmt.Errorf("live worker fingerprint mismatch (expected %s, got %s)", store.FP, health.Fingerprint)
	}
	if health.Profile != cfg.Profile {
		return nil, fmt.Errorf("live worker profile mismatch (expected %s, got %s)", cfg.Profile, health.Profile)
	}
	return &health, nil
}

func cmdDoctor(args []string) error {
	fs := flag.NewFlagSet("doctor", flag.ContinueOnError)
	stateDir := fs.String("state", defaultStateDir(), "node state directory")
	live := fs.Bool("live", false, "verify a live serving worker matches on-disk identity and profile")
	expectProfile := fs.String("expect-profile", "", "require worker profile to match this value")
	timeout := fs.Duration("timeout", 5*time.Second, "timeout for live health probe")
	if err := fs.Parse(args); err != nil {
		return err
	}
	warnings := []string{}
	hardErrors := []string{}
	store, err := identity.Open(*stateDir)
	if err != nil {
		return fmt.Errorf("state check failed: %w", err)
	}
	cfg := store.Config()
	if keyInfo, err := os.Lstat(store.Path("node.key")); err == nil {
		if keyInfo.Mode().Perm()&0o077 != 0 {
			msg := fmt.Sprintf("node.key permissions %04o are too permissive; run chmod 0600 on node.key", keyInfo.Mode().Perm())
			warnings = append(warnings, msg)
			hardErrors = append(hardErrors, msg)
		}
	}
	if *expectProfile != "" && string(cfg.Profile) != *expectProfile {
		hardErrors = append(hardErrors, fmt.Sprintf("configured profile %q does not match expected profile %q", cfg.Profile, *expectProfile))
	}
	if runtime.GOOS == "darwin" {
		if cfg.PressureSocket != "" && len(cfg.PressureSocket) >= 100 {
			warnings = append(warnings, fmt.Sprintf("pressure socket path %q (%d bytes) is near or exceeds macOS's 104-byte Unix socket limit; configure a shorter pressureSocket path", cfg.PressureSocket, len(cfg.PressureSocket)))
		}
		for _, r := range cfg.AllowedRoots {
			if profile.IsMacOSTCCProtected(r) {
				warnings = append(warnings, fmt.Sprintf("allowed root %s is macOS TCC-protected (Desktop/Documents/Downloads); background jobs may fail without Full Disk Access", r))
			}
		}
	}
	ts := sys.ProbeTailscaleKey()
	if ts == nil {
		warnings = append(warnings, "tailscale CLI not detected; ensure Tailscale is installed for seamless LAN/WAN connectivity")
	} else if ts.Warning != "" {
		warnings = append(warnings, ts.Warning)
	}
	if len(store.ActivePeers()) == 0 {
		warnings = append(warnings, "no active linked Vorteo Hosts yet; run `vorteo-node link <token>`")
	}

	var liveHealth *daemon.HealthResponse
	var liveError string
	liveReachable := false
	if *live {
		h, probeErr := probeLiveHealth(store, *timeout)
		if probeErr != nil {
			liveError = probeErr.Error()
			hardErrors = append(hardErrors, probeErr.Error())
		} else {
			liveHealth = h
			liveReachable = true
			if *expectProfile != "" && string(h.Profile) != *expectProfile {
				hardErrors = append(hardErrors, fmt.Sprintf("live worker profile %q does not match expected profile %q", h.Profile, *expectProfile))
			}
		}
	}

	ok := len(hardErrors) == 0 && ((*live && liveReachable) || (!*live && len(warnings) == 0))
	report := map[string]any{
		"ok":            ok,
		"healthy":       len(hardErrors) == 0,
		"liveReachable": liveReachable,
		"nodeId":        cfg.NodeID,
		"fingerprint":   store.FP,
		"version":       daemon.BuildVersion,
		"profile":       cfg.Profile,
		"listenAddr":    cfg.ListenAddr,
		"os":            sys.OSName(),
		"arch":          sys.ArchName(),
		"toolchains":    sys.ProbeToolchains(),
		"tailscaleKey":  ts,
		"errors":        hardErrors,
		"warnings":      warnings,
	}
	if liveHealth != nil {
		report["live"] = liveHealth
	}
	if liveError != "" {
		report["liveError"] = liveError
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(report); err != nil {
		return err
	}
	if (*live || *expectProfile != "") && !ok {
		return fmt.Errorf("doctor verification failed: %s", strings.Join(hardErrors, "; "))
	}
	return nil
}

func cmdService(args []string) error {
	fs := flag.NewFlagSet("service", flag.ContinueOnError)
	stateDir := fs.String("state", defaultStateDir(), "node state directory")
	binPath := fs.String("binary", "", "path to vorteo-node binary (defaults to current executable)")
	userName := fs.String("user", "", "service user account")
	groupName := fs.String("group", "", "service primary group (e.g. staff on macOS)")
	homeDir := fs.String("home", "", "explicit HOME environment variable for headless LaunchDaemon / systemd")
	tmpDir := fs.String("tmpdir", "", "explicit TMPDIR environment variable (e.g. inside an APFS quota volume)")
	systemWide := fs.Bool("system", false, "generate system-wide daemon unit instead of user agent")
	if err := fs.Parse(args); err != nil {
		return err
	}
	bin := *binPath
	if bin == "" {
		var err error
		bin, err = os.Executable()
		if err != nil {
			return err
		}
	}
	unit, err := sys.RenderServiceUnit(sys.ServiceSpec{
		BinaryPath: bin,
		StateDir:   *stateDir,
		User:       *userName,
		Group:      *groupName,
		HomeDir:    *homeDir,
		TmpDir:     *tmpDir,
		SystemWide: *systemWide,
	})
	if err != nil {
		return err
	}
	_, err = os.Stdout.WriteString(unit)
	return err
}

func cmdAudit(args []string) error {
	if len(args) < 1 || args[0] != "verify" {
		return errors.New("usage: vorteo-node audit verify --cert <node.crt> --log <events.jsonl> [--checkpoint <head.json>]")
	}
	fs := flag.NewFlagSet("audit verify", flag.ContinueOnError)
	cert := fs.String("cert", "", "path to node.crt")
	logPath := fs.String("log", "", "path to events.jsonl")
	ckpt := fs.String("checkpoint", "", "optional path to trusted head.json checkpoint")
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}
	last, err := audit.VerifyFiles(*cert, *logPath, *ckpt)
	if err != nil {
		return err
	}
	fmt.Printf("OK: verified %d signed records (head=%s)\n", last.Record.Sequence, last.ID())
	return nil
}

func cmdManifest(args []string) error {
	if len(args) < 1 {
		return errors.New("usage: vorteo-node manifest <keygen|sign|verify>")
	}
	switch args[0] {
	case "keygen":
		pub, priv, err := ed25519.GenerateKey(nil)
		if err != nil {
			return err
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(map[string]string{
			"publicKeyHex":  hex.EncodeToString(pub),
			"privateKeyHex": hex.EncodeToString(priv),
		})
	case "sign":
		fs := flag.NewFlagSet("manifest sign", flag.ContinueOnError)
		keyHex := fs.String("key", os.Getenv("VORTEO_NODE_RELEASE_KEY"), "Ed25519 private key hex")
		channel := fs.String("channel", "beta", "release channel")
		version := fs.String("version", "", "release version")
		artifactsPath := fs.String("artifacts", "", "JSON file mapping os/arch -> {url,sha256,size}")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		privBytes, err := hex.DecodeString(strings.TrimSpace(*keyHex))
		if err != nil || len(privBytes) != ed25519.PrivateKeySize {
			return errors.New("invalid Ed25519 private key hex")
		}
		var arts map[string]updater.Artifact
		if err := identity.LoadJSON(*artifactsPath, &arts); err != nil {
			return err
		}
		sm, err := updater.SignManifest(updater.ManifestPayload{
			Channel:     *channel,
			Version:     *version,
			WireVersion: protocol.WireVersion,
			PublishedAt: time.Now().Unix(),
			Artifacts:   arts,
		}, ed25519.PrivateKey(privBytes))
		if err != nil {
			return err
		}
		// Emit compact JSON (no SetIndent) so json.RawMessage payload bytes stay exact.
		enc := json.NewEncoder(os.Stdout)
		enc.SetEscapeHTML(false)
		return enc.Encode(sm)
	case "verify":
		fs := flag.NewFlagSet("manifest verify", flag.ContinueOnError)
		pubHex := fs.String("pub", "", "Ed25519 public key hex")
		manifestPath := fs.String("manifest", "", "signed manifest JSON file")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		pub, err := updater.ParseHexPubKey(*pubHex)
		if err != nil {
			return err
		}
		var sm updater.SignedManifest
		if err := identity.LoadJSON(*manifestPath, &sm); err != nil {
			return err
		}
		p, err := updater.VerifyManifest(sm, pub)
		if err != nil {
			return err
		}
		fmt.Printf("OK: channel=%s version=%s wire=%d artifacts=%d\n", p.Channel, p.Version, p.WireVersion, len(p.Artifacts))
		return nil
	default:
		return fmt.Errorf("unknown manifest subcommand %q", args[0])
	}
}

func cmdFSHelper(args []string) error {
	if len(args) < 1 {
		return errors.New("usage: vorteo-node _fs-helper <fs|transfer-pull-stat|transfer-pull-chunk|transfer-push-publish>")
	}
	switch args[0] {
	case "fs":
		return fsops.RunHelper(os.Stdin, os.Stdout)
	case "transfer-pull-stat", "transfer-pull-chunk", "transfer-push-publish":
		return transfer.RunHelper(args[0], os.Stdin, os.Stdout)
	default:
		return fmt.Errorf("unknown _fs-helper mode %q", args[0])
	}
}

func cmdUpdate(args []string) error {
	if len(args) < 1 {
		return errors.New("usage: vorteo-node update <check|apply> [--state ...] [--manifest-url ...] [--pub ...] [--rollback-ttl 60s]")
	}
	sub := args[0]
	fs := flag.NewFlagSet("update", flag.ContinueOnError)
	stateDir := fs.String("state", defaultStateDir(), "node state directory")
	manifestURL := fs.String("manifest-url", "", "signed manifest URL")
	pubHex := fs.String("pub", "", "Ed25519 public key hex")
	rollbackTTL := fs.Duration("rollback-ttl", 60*time.Second, "health check timeout before automatic rollback")
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}
	store, err := identity.Open(*stateDir)
	if err != nil {
		return err
	}
	cfg := store.Config()
	url := *manifestURL
	if url == "" {
		url = cfg.UpdateManifestURL
	}
	pk := *pubHex
	if pk == "" {
		pk = cfg.UpdatePublicKey
	}
	if url == "" || pk == "" {
		return errors.New("manifest-url and pub key are required")
	}
	pub, err := updater.ParseHexPubKey(pk)
	if err != nil {
		return err
	}
	sm, err := updater.FetchSignedManifest(context.Background(), nil, url)
	if err != nil {
		return err
	}
	payload, err := updater.VerifyManifest(sm, pub)
	if err != nil {
		return err
	}
	if cfg.UpdateChannel != "" && payload.Channel != cfg.UpdateChannel {
		return fmt.Errorf("manifest channel %q does not match configured channel %q", payload.Channel, cfg.UpdateChannel)
	}
	if sub == "check" {
		enc := json.NewEncoder(os.Stdout)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		return enc.Encode(map[string]any{
			"currentVersion": daemon.BuildVersion,
			"latestVersion":  payload.Version,
			"channel":        payload.Channel,
			"updateNeeded":   updater.CompareVersions(payload.Version, daemon.BuildVersion) > 0,
		})
	}
	if sub == "apply" {
		var lastPublishedAt int64
		if prev, err := updater.LoadLastUpdate(store.Root); err == nil && !prev.RolledBack {
			lastPublishedAt = prev.NewPublishedAt
		}
		currentLink := store.Path("current")
		serviceRestarted := false
		mgr := &updater.Manager{
			ReleasesDir:     store.Path("releases"),
			CurrentLink:     currentLink,
			PrevLink:        store.Path("previous"),
			PubKey:          pub,
			ExpectedChannel: cfg.UpdateChannel,
			CurrentVersion:  daemon.BuildVersion,
			LastPublishedAt: lastPublishedAt,
			RollbackTTL:     *rollbackTTL,
			RestartFn: func() error {
				restarted, err := sys.RestartRegisteredService()
				serviceRestarted = restarted
				return err
			},
			HealthFn: func(ctx context.Context) error {
				out, err := exec.CommandContext(ctx, currentLink, "version").CombinedOutput()
				if err != nil {
					return fmt.Errorf("new binary version check failed: %w (%s)", err, strings.TrimSpace(string(out)))
				}
				if !strings.Contains(string(out), "vorteo-node ") {
					return fmt.Errorf("unexpected version output: %q", strings.TrimSpace(string(out)))
				}
				if serviceRestarted {
					if err := sys.CheckRegisteredServiceRunning(ctx); err != nil {
						return err
					}
				}
				return nil
			},
		}
		res, err := mgr.ApplyFromManifest(context.Background(), sm, "")
		_ = updater.PersistPendingUpdate(store.Root, res)
		if err != nil {
			return err
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		return enc.Encode(res)
	}
	return fmt.Errorf("unknown update subcommand %q", sub)
}
