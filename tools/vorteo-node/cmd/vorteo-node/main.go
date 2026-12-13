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
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/audit"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/daemon"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/profile"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/protocol"
	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/sys"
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
	if err := fs.Parse(args); err != nil {
		return err
	}
	var rootList []string
	for _, r := range strings.Split(*roots, ",") {
		if t := strings.TrimSpace(r); t != "" {
			rootList = append(rootList, t)
		}
	}
	cfg := identity.Config{
		Name:           *name,
		Profile:        protocol.ExecutionProfile(*prof),
		AuditMode:      protocol.AuditMode(*auditMode),
		ListenAddr:     *listen,
		UpdateChannel:  *channel,
		AllowedRoots:   rootList,
		PressureSocket: *pressureSock,
	}
	if cfg.PressureSocket == "" {
		cfg.PressureSocket = filepath.Join(*stateDir, "pressure.sock")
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
	caps := fs.String("capabilities", "exec,fs:read,fs:write,transfer,telemetry", "comma-separated capabilities")
	weight := fs.Float64("share-weight", 1.0, "relative DRF fair-share weight")
	if err := fs.Parse(reorderFlagsFirst(args)); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return errors.New("usage: vorteo-node link <pairing-token> [flags]")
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
	var capList []protocol.Capability
	for _, c := range strings.Split(*caps, ",") {
		if t := strings.TrimSpace(c); t != "" {
			capList = append(capList, protocol.Capability(t))
		}
	}
	grant := identity.PeerGrant{
		HostID:       tok.HostID,
		Label:        tok.HostLabel,
		Fingerprint:  tok.HostFingerprint,
		CertPEM:      tok.HostCertPEM,
		Endpoint:     tok.HostEndpoint,
		Direction:    tok.Direction,
		Tenant:       *tenant,
		OSUser:       *osUser,
		AllowedRoots: rootList,
		DefaultRoot:  *defaultRoot,
		Capabilities: capList,
		ShareWeight:  *weight,
	}
	if grant.Direction == "" {
		grant.Direction = "inbound"
	}
	if _, err := profile.Resolve(store.Config(), grant); err != nil {
		return fmt.Errorf("invalid grant for profile %s: %w", store.Config().Profile, err)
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

func cmdDoctor(args []string) error {
	fs := flag.NewFlagSet("doctor", flag.ContinueOnError)
	stateDir := fs.String("state", defaultStateDir(), "node state directory")
	if err := fs.Parse(args); err != nil {
		return err
	}
	var warnings []string
	store, err := identity.Open(*stateDir)
	if err != nil {
		return fmt.Errorf("state check failed: %w", err)
	}
	cfg := store.Config()
	if runtime.GOOS == "darwin" {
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
	report := map[string]any{
		"ok":           len(warnings) == 0,
		"nodeId":       cfg.NodeID,
		"profile":      cfg.Profile,
		"os":           sys.OSName(),
		"arch":         sys.ArchName(),
		"toolchains":   sys.ProbeToolchains(),
		"tailscaleKey": ts,
		"warnings":     warnings,
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(report)
}

func cmdService(args []string) error {
	fs := flag.NewFlagSet("service", flag.ContinueOnError)
	stateDir := fs.String("state", defaultStateDir(), "node state directory")
	binPath := fs.String("binary", "", "path to vorteo-node binary (defaults to current executable)")
	userName := fs.String("user", "", "service user account")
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
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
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

func cmdUpdate(args []string) error {
	if len(args) < 1 {
		return errors.New("usage: vorteo-node update <check|apply> [--state ...] [--manifest-url ...] [--pub ...]")
	}
	sub := args[0]
	fs := flag.NewFlagSet("update", flag.ContinueOnError)
	stateDir := fs.String("state", defaultStateDir(), "node state directory")
	manifestURL := fs.String("manifest-url", "", "signed manifest URL")
	pubHex := fs.String("pub", "", "Ed25519 public key hex")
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
	if sub == "check" {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(map[string]any{
			"currentVersion": daemon.BuildVersion,
			"latestVersion":  payload.Version,
			"channel":        payload.Channel,
			"updateNeeded":   payload.Version != daemon.BuildVersion,
		})
	}
	if sub == "apply" {
		mgr := &updater.Manager{
			ReleasesDir: store.Path("releases"),
			CurrentLink: store.Path("current"),
			PrevLink:    store.Path("previous"),
			PubKey:      pub,
			RollbackTTL: 60 * time.Second,
		}
		res, err := mgr.ApplyFromManifest(context.Background(), sm, "")
		_ = updater.PersistPendingUpdate(store.Root, res)
		if err != nil {
			return err
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(res)
	}
	return fmt.Errorf("unknown update subcommand %q", sub)
}
