import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const INSTALL_SCRIPT = path.join(REPO_ROOT, "scripts/vorteo-node/install-node.sh");
const GO_MODULE_DIR = path.join(REPO_ROOT, "tools/vorteo-node");

function hostAssetName() {
  const osName = process.platform === "darwin" ? "darwin" : "linux";
  const archName = process.arch === "arm64" ? "arm64" : "amd64";
  return `vorteo-node-${osName}-${archName}`;
}

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

test("install-node.sh honours scoped-user CLI flags and fails closed on missing roots or unknown flags", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "vorteo-install-node-test-"));
  try {
    const pinnedVersion = "26.12.1301";
    const asset = hostAssetName();
    const payloadDir = path.join(tmp, "payload");
    mkdirSync(payloadDir, { recursive: true });
    const builtBin = path.join(payloadDir, asset);
    execFileSync(
      "go",
      [
        "build",
        "-ldflags",
        `-X github.com/terran-labs/vorteo/tools/vorteo-node/internal/daemon.BuildVersion=${pinnedVersion}`,
        "-o",
        builtBin,
        "./cmd/vorteo-node",
      ],
      { cwd: GO_MODULE_DIR, stdio: "pipe" },
    );
    const binDigest = sha256File(builtBin);
    writeFileSync(path.join(payloadDir, "VERSION"), `${pinnedVersion}\n`);
    writeFileSync(path.join(payloadDir, "SHA256SUMS.txt"), `${binDigest}  ${asset}\n`);

    const jailRoot = path.join(tmp, "jail-work");
    const stateDir = path.join(tmp, "state");
    const binDir = path.join(tmp, "bin");
    mkdirSync(jailRoot, { recursive: true });
    mkdirSync(binDir, { recursive: true });

    // 1. Rejects scoped-user without --roots (never falls back to full-user)
    assert.throws(
      () =>
        execFileSync(
          "bash",
          [
            INSTALL_SCRIPT,
            "--profile",
            "scoped-user",
            "--listen",
            "127.0.0.1:19449",
            "--state",
            stateDir,
            "--bin",
            path.join(binDir, "vorteo-node"),
            "--payload-dir",
            payloadDir,
            "--version",
            pinnedVersion,
            "--sha256",
            binDigest,
            "--no-service",
          ],
          { encoding: "utf8", stdio: "pipe" },
        ),
      /scoped-user without explicit --roots/i,
    );
    assert.equal(existsSync(path.join(stateDir, "config.json")), false);

    // 2. Rejects unknown flags
    assert.throws(
      () =>
        execFileSync("bash", [INSTALL_SCRIPT, "--bogus-flag"], { encoding: "utf8", stdio: "pipe" }),
      /Unknown option/i,
    );

    // 3. Rejects SHA-256 mismatch and version mismatch on --payload-dir
    assert.throws(
      () =>
        execFileSync(
          "bash",
          [
            INSTALL_SCRIPT,
            "--profile",
            "scoped-user",
            "--roots",
            jailRoot,
            "--state",
            stateDir,
            "--bin",
            path.join(binDir, "vorteo-node"),
            "--payload-dir",
            payloadDir,
            "--version",
            pinnedVersion,
            "--sha256",
            "0".repeat(64),
            "--no-service",
          ],
          { encoding: "utf8", stdio: "pipe" },
        ),
      /SHA-256 pin mismatch/i,
    );
    assert.throws(
      () =>
        execFileSync(
          "bash",
          [
            INSTALL_SCRIPT,
            "--profile",
            "scoped-user",
            "--roots",
            jailRoot,
            "--state",
            stateDir,
            "--bin",
            path.join(binDir, "vorteo-node"),
            "--payload-dir",
            payloadDir,
            "--version",
            "99.99.9999",
            "--no-service",
          ],
          { encoding: "utf8", stdio: "pipe" },
        ),
      /version mismatch/i,
    );
    assert.equal(existsSync(path.join(stateDir, "config.json")), false);

    // 4. Installs cleanly from verified --payload-dir with pinned version and SHA-256
    execFileSync(
      "bash",
      [
        INSTALL_SCRIPT,
        "--profile",
        "scoped-user",
        "--roots",
        jailRoot,
        "--listen",
        "127.0.0.1:19449",
        "--state",
        stateDir,
        "--bin",
        path.join(binDir, "vorteo-node"),
        "--payload-dir",
        payloadDir,
        "--version",
        pinnedVersion,
        "--sha256",
        binDigest,
        "--no-service",
      ],
      { encoding: "utf8", stdio: "pipe" },
    );

    const cfg = JSON.parse(readFileSync(path.join(stateDir, "config.json"), "utf8"));
    assert.equal(cfg.profile, "scoped-user");
    assert.equal(cfg.listenAddr, "127.0.0.1:19449");
    assert.ok(Array.isArray(cfg.allowedRoots) && cfg.allowedRoots.length === 1);
    assert.equal(existsSync(path.join(binDir, "vorteo-worker")), true);
    assert.equal(existsSync(path.join(binDir, "vorteo-node")), true);
    const verOut = execFileSync(path.join(binDir, "vorteo-worker"), ["version"], {
      encoding: "utf8",
    });
    assert.match(verOut, new RegExp(pinnedVersion.replaceAll(".", "\\.")));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("install-node.sh verifies SHA-256 on --payload-url and refuses tampered downloads", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "vorteo-install-url-test-"));
  const asset = hostAssetName();
  const pinnedVersion = "26.12.1301";
  const builtBin = path.join(tmp, asset);
  execFileSync(
    "go",
    [
      "build",
      "-ldflags",
      `-X github.com/terran-labs/vorteo/tools/vorteo-node/internal/daemon.BuildVersion=${pinnedVersion}`,
      "-o",
      builtBin,
      "./cmd/vorteo-node",
    ],
    { cwd: GO_MODULE_DIR, stdio: "pipe" },
  );
  const binBytes = readFileSync(builtBin);
  const binDigest = createHash("sha256").update(binBytes).digest("hex");
  let tamper = false;
  const server = http.createServer((req, res) => {
    if (req.url === `/${asset}`) {
      res.writeHead(200);
      res.end(tamper ? Buffer.from("tampered-binary") : binBytes);
      return;
    }
    if (req.url === "/SHA256SUMS.txt") {
      res.writeHead(200);
      res.end(`${binDigest}  ${asset}\n`);
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    const jailRoot = path.join(tmp, "work");
    const stateDir = path.join(tmp, "state");
    const binDir = path.join(tmp, "bin");
    mkdirSync(jailRoot, { recursive: true });
    mkdirSync(binDir, { recursive: true });

    // Refuses --payload-url without --version
    await assert.rejects(
      () =>
        execFileAsync("bash", [
          INSTALL_SCRIPT,
          "--profile",
          "scoped-user",
          "--roots",
          jailRoot,
          "--state",
          stateDir,
          "--bin",
          path.join(binDir, "vorteo-node"),
          "--payload-url",
          baseUrl,
          "--no-service",
        ]),
      /without explicit --version/i,
    );

    // Refuses tampered payload over HTTP
    tamper = true;
    await assert.rejects(
      () =>
        execFileAsync("bash", [
          INSTALL_SCRIPT,
          "--profile",
          "scoped-user",
          "--roots",
          jailRoot,
          "--state",
          stateDir,
          "--bin",
          path.join(binDir, "vorteo-node"),
          "--payload-url",
          baseUrl,
          "--version",
          pinnedVersion,
          "--sha256",
          binDigest,
          "--no-service",
        ]),
      /SHA-256 verification failed/i,
    );
    assert.equal(existsSync(path.join(stateDir, "config.json")), false);

    // Succeeds when payload matches SHA256SUMS.txt + --sha256
    tamper = false;
    await execFileAsync("bash", [
      INSTALL_SCRIPT,
      "--profile",
      "scoped-user",
      "--roots",
      jailRoot,
      "--listen",
      "127.0.0.1:19451",
      "--state",
      stateDir,
      "--bin",
      path.join(binDir, "vorteo-node"),
      "--payload-url",
      baseUrl,
      "--version",
      pinnedVersion,
      "--sha256",
      binDigest,
      "--no-service",
    ]);
    const cfg = JSON.parse(readFileSync(path.join(stateDir, "config.json"), "utf8"));
    assert.equal(cfg.profile, "scoped-user");
    assert.equal(existsSync(path.join(stateDir, "releases", pinnedVersion, "vorteo-node")), true);
    // Keep unused import check clean by exercising copyFileSync in a corrupted-sums test
    const badDir = path.join(tmp, "bad-payload");
    mkdirSync(badDir, { recursive: true });
    copyFileSync(builtBin, path.join(badDir, asset));
    writeFileSync(path.join(badDir, "VERSION"), `${pinnedVersion}\n`);
    assert.throws(
      () =>
        execFileSync(
          "bash",
          [
            INSTALL_SCRIPT,
            "--profile",
            "scoped-user",
            "--roots",
            jailRoot,
            "--state",
            path.join(tmp, "state2"),
            "--bin",
            path.join(binDir, "vorteo-node"),
            "--payload-dir",
            badDir,
            "--no-service",
          ],
          { encoding: "utf8", stdio: "pipe" },
        ),
      /Missing checksum manifest/i,
    );
  } finally {
    server.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("install-worker.sh runs unified Matrix installer UX (--help, --demo, --yes, --upgrade, --governor steward)", () => {
  const WORKER_SCRIPT = path.join(REPO_ROOT, "scripts/vorteo-node/install-worker.sh");
  const tmp = mkdtempSync(path.join(os.tmpdir(), "vorteo-install-worker-test-"));
  try {
    const osName = process.platform === "darwin" ? "darwin" : "linux";
    const archName = process.arch === "arm64" ? "arm64" : "amd64";
    const asset = `vorteo-worker-${osName}-${archName}`;
    const pinnedVersion = "26.12.1401";
    const payloadDir = path.join(tmp, "payload");
    mkdirSync(payloadDir, { recursive: true });
    const builtBin = path.join(payloadDir, asset);
    execFileSync(
      "go",
      [
        "build",
        "-ldflags",
        `-X github.com/terran-labs/vorteo/tools/vorteo-node/internal/daemon.BuildVersion=${pinnedVersion}`,
        "-o",
        builtBin,
        "./cmd/vorteo-worker",
      ],
      { cwd: GO_MODULE_DIR, stdio: "pipe" },
    );
    const binDigest = sha256File(builtBin);
    writeFileSync(path.join(payloadDir, "VERSION"), `${pinnedVersion}\n`);
    writeFileSync(path.join(payloadDir, "SHA256SUMS.txt"), `${binDigest}  ${asset}\n`);

    const helpOut = execFileSync("bash", [WORKER_SCRIPT, "--help"], { encoding: "utf8" });
    assert.match(helpOut, /Vorteo Node Installer/);
    assert.match(helpOut, /--governor/);
    assert.match(helpOut, /--demo/);

    // Reject removed multi-tenant-system profile
    assert.throws(
      () =>
        execFileSync("bash", [WORKER_SCRIPT, "--profile", "multi-tenant-system"], {
          encoding: "utf8",
          stdio: "pipe",
        }),
      /Invalid --profile/i,
    );

    // Demo mode previews Matrix banner and steps without creating state files
    const stateDir = path.join(tmp, "state");
    const binDir = path.join(tmp, "bin");
    mkdirSync(binDir, { recursive: true });
    const demoOut = execFileSync("bash", [WORKER_SCRIPT, "--demo", "--payload-dir", payloadDir], {
      encoding: "utf8",
    });
    assert.match(demoOut, /YOUR MACHINE\. YOUR AGENTS\. YOUR COMMAND\./);
    assert.equal(existsSync(path.join(stateDir, "config.json")), false);

    // Fresh --yes install + in-place --upgrade preserving nodeId
    execFileSync(
      "bash",
      [
        WORKER_SCRIPT,
        "--yes",
        "--profile",
        "full-user",
        "--governor",
        "steward",
        "--min-free-disk",
        "30G",
        "--state",
        stateDir,
        "--bin",
        path.join(binDir, "vorteo-worker"),
        "--payload-dir",
        payloadDir,
        "--no-service",
      ],
      { encoding: "utf8", stdio: "pipe" },
    );
    const cfg1 = JSON.parse(readFileSync(path.join(stateDir, "config.json"), "utf8"));
    assert.equal(cfg1.profile, "full-user");
    assert.equal(cfg1.governor, "steward");
    assert.equal(existsSync(path.join(binDir, "vorteo-worker")), true);
    assert.equal(existsSync(path.join(binDir, "vorteo-node")), true);

    execFileSync(
      "bash",
      [
        WORKER_SCRIPT,
        "--upgrade",
        "--yes",
        "--state",
        stateDir,
        "--bin",
        path.join(binDir, "vorteo-worker"),
        "--payload-dir",
        payloadDir,
        "--no-service",
      ],
      { encoding: "utf8", stdio: "pipe" },
    );
    const cfg2 = JSON.parse(readFileSync(path.join(stateDir, "config.json"), "utf8"));
    assert.equal(cfg2.nodeId, cfg1.nodeId);
    assert.equal(cfg2.governor, "steward");

    // Refuses plain http:// --payload-url without --sha256
    assert.throws(
      () =>
        execFileSync(
          "bash",
          [
            WORKER_SCRIPT,
            "--yes",
            "--payload-url",
            "http://127.0.0.1:1",
            "--version",
            pinnedVersion,
            "--no-service",
          ],
          { encoding: "utf8", stdio: "pipe" },
        ),
      /plain http:\/\/ --payload-url without explicit --sha256/i,
    );

    // Refuses legacy multi-tenant-system state dir BEFORE swapping `current` symlink
    const legacyState = path.join(tmp, "legacy-state");
    mkdirSync(legacyState, { recursive: true });
    writeFileSync(
      path.join(legacyState, "config.json"),
      JSON.stringify({ nodeId: "node_old", profile: "multi-tenant-system" }),
    );
    const sentinelBin = path.join(legacyState, "old-bin");
    writeFileSync(sentinelBin, "#!/bin/sh\necho old\n");
    execFileSync("ln", ["-s", sentinelBin, path.join(legacyState, "current")]);
    assert.throws(
      () =>
        execFileSync(
          "bash",
          [
            WORKER_SCRIPT,
            "--yes",
            "--state",
            legacyState,
            "--bin",
            path.join(binDir, "vorteo-worker"),
            "--payload-dir",
            payloadDir,
            "--no-service",
          ],
          { encoding: "utf8", stdio: "pipe" },
        ),
      /multi-tenant-system/i,
    );
    const currentTarget = execFileSync("readlink", [path.join(legacyState, "current")], {
      encoding: "utf8",
    }).trim();
    assert.equal(currentTarget, sentinelBin);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("install-worker.sh resolves latest node-* release from large (>200 KiB) GitHub API JSON without SIGPIPE", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "vorteo-install-worker-sigpipe-"));
  try {
    const WORKER_SCRIPT = path.join(REPO_ROOT, "scripts/vorteo-node/install-worker.sh");
    const osName = process.platform === "darwin" ? "darwin" : "linux";
    const archName = process.arch === "arm64" ? "arm64" : "amd64";
    const workerAsset = `vorteo-worker-${osName}-${archName}`;
    const pinnedVersion = "26.12.14-beta.99";

    const fixtures = path.join(tmp, "fixtures");
    const shimDir = path.join(tmp, "shim-bin");
    mkdirSync(fixtures, { recursive: true });
    mkdirSync(shimDir, { recursive: true });

    const stubBin = path.join(fixtures, workerAsset);
    writeFileSync(stubBin, '#!/bin/sh\necho "STUB_WORKER_DEMO $*"\n', { mode: 0o755 });
    const digest = sha256File(stubBin);
    writeFileSync(path.join(fixtures, "SHA256SUMS.txt"), `${digest}  ${workerAsset}\n`);

    // Build a >250 KiB GitHub Releases JSON payload where the matching beta tag appears early.
    // Under set -o pipefail, piping this into `awk ... exit` triggers SIGPIPE (exit 141).
    const padding = "x".repeat(4096);
    const entries = [
      { tag_name: `node-${pinnedVersion}`, body: "first matching worker release" },
      ...Array.from({ length: 70 }, (_, idx) => ({
        tag_name: `release-26.12.${1000 + idx}`,
        body: padding,
      })),
    ];
    writeFileSync(path.join(fixtures, "releases.json"), JSON.stringify(entries, null, 2));

    const curlShim = path.join(shimDir, "curl");
    writeFileSync(
      curlShim,
      `#!/bin/sh
set -eu
out=""
url=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
case "$url" in
  *"/releases?per_page="*) src="${fixtures}/releases.json" ;;
  *"/node-${pinnedVersion}/SHA256SUMS.txt") src="${fixtures}/SHA256SUMS.txt" ;;
  *"/node-${pinnedVersion}/${workerAsset}") src="${fixtures}/${workerAsset}" ;;
  *) echo "unexpected url: $url" >&2; exit 22 ;;
esac
if [ -n "$out" ]; then
  cp "$src" "$out"
else
  cat "$src"
fi
`,
      { mode: 0o755 },
    );

    const out = execFileSync(
      "bash",
      [WORKER_SCRIPT, "--demo", "--state", path.join(tmp, "empty-state")],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${shimDir}:/usr/bin:/bin`,
        },
        stdio: "pipe",
      },
    );
    assert.match(out, /STUB_WORKER_DEMO install --demo/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("install-node.sh preserves real previous rollback target on same-version vorteo-worker->vorteo-node reinstall and fails closed without profile", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "vorteo-node-samever-"));
  try {
    const pinnedVersion = "26.12.15-samever";
    const priorVersion = "26.12.14-prior";
    const payloadDir = path.join(tmp, "payload");
    const assetName = hostAssetName();
    mkdirSync(payloadDir, { recursive: true });
    const binPath = path.join(payloadDir, assetName);
    execFileSync(
      "go",
      [
        "build",
        "-ldflags",
        `-X github.com/terran-labs/vorteo/tools/vorteo-node/internal/daemon.BuildVersion=${pinnedVersion}`,
        "-o",
        binPath,
        "./cmd/vorteo-node",
      ],
      { cwd: GO_MODULE_DIR, stdio: "pipe" },
    );
    const binDigest = sha256File(binPath);
    writeFileSync(path.join(payloadDir, "VERSION"), `${pinnedVersion}\n`);
    writeFileSync(path.join(payloadDir, "SHA256SUMS.txt"), `${binDigest}  ${assetName}\n`);

    const stateDir = path.join(tmp, "state");
    const binDir = path.join(tmp, "bin");
    mkdirSync(binDir, { recursive: true });

    // Non-TTY fresh install without --profile or --yes must fail closed with clear guidance
    await assert.rejects(
      () =>
        execFileAsync(
          "bash",
          [
            INSTALL_SCRIPT,
            "--payload-dir",
            payloadDir,
            "--version",
            pinnedVersion,
            "--sha256",
            binDigest,
            "--state",
            stateDir,
            "--bin",
            path.join(binDir, "vorteo-node"),
            "--no-service",
          ],
          { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: tmp } },
        ),
      /pass --profile full-user \(or --profile scoped-user --roots <dirs>\), or --yes/i,
    );

    // Seed an existing installation where current points to releases/<pinnedVersion>/vorteo-worker
    // and previous points to releases/<priorVersion>/vorteo-worker.
    const priorRelease = path.join(stateDir, "releases", priorVersion, "vorteo-worker");
    const sameVerLegacy = path.join(stateDir, "releases", pinnedVersion, "vorteo-worker");
    mkdirSync(path.dirname(priorRelease), { recursive: true });
    mkdirSync(path.dirname(sameVerLegacy), { recursive: true });
    copyFileSync(binPath, priorRelease);
    copyFileSync(binPath, sameVerLegacy);
    await execFileAsync("bash", [
      INSTALL_SCRIPT,
      "--payload-dir",
      payloadDir,
      "--version",
      pinnedVersion,
      "--sha256",
      binDigest,
      "--profile",
      "full-user",
      "--listen",
      "127.0.0.1:19453",
      "--state",
      stateDir,
      "--bin",
      path.join(binDir, "vorteo-node"),
      "--no-service",
    ]);
    // Re-point current to legacy same-version vorteo-worker and previous to priorVersion
    rmSync(path.join(stateDir, "current"), { force: true });
    rmSync(path.join(stateDir, "previous"), { force: true });
    await execFileAsync("ln", ["-s", sameVerLegacy, path.join(stateDir, "current")]);
    await execFileAsync("ln", ["-s", priorRelease, path.join(stateDir, "previous")]);

    // Reinstalling the SAME version as vorteo-node must NOT overwrite previous with sameVerLegacy
    await execFileAsync("bash", [
      INSTALL_SCRIPT,
      "--payload-dir",
      payloadDir,
      "--version",
      pinnedVersion,
      "--sha256",
      binDigest,
      "--upgrade",
      "--state",
      stateDir,
      "--bin",
      path.join(binDir, "vorteo-node"),
      "--no-service",
    ]);
    assert.equal(
      readlinkSync(path.join(stateDir, "current")),
      path.join(stateDir, "releases", pinnedVersion, "vorteo-node"),
    );
    assert.equal(readlinkSync(path.join(stateDir, "previous")), priorRelease);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// The tray is optional: nothing about it may fail a daemon install, and it is never installed
// from a source whose checksum file nothing vouches for. Linux only, where the installer has a
// tray step at all.
test(
  "install-node.sh installs the Linux tray only on --tray from an unpinned verified archive, and a bad tray never fails the daemon install",
  { skip: process.platform !== "linux" },
  async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "vorteo-node-tray-"));
    try {
      const pinnedVersion = "26.12.15-traytest";
      const payloadDir = path.join(tmp, "payload");
      const assetName = hostAssetName();
      const trayAsset = assetName.replace("vorteo-node-", "vorteo-node-tray-") + ".tar.gz";
      mkdirSync(payloadDir, { recursive: true });
      const binPath = path.join(payloadDir, assetName);
      execFileSync(
        "go",
        [
          "build",
          "-ldflags",
          `-X github.com/terran-labs/vorteo/tools/vorteo-node/internal/daemon.BuildVersion=${pinnedVersion}`,
          "-o",
          binPath,
          "./cmd/vorteo-node",
        ],
        { cwd: GO_MODULE_DIR, stdio: "pipe" },
      );
      const binDigest = sha256File(binPath);
      // A stand-in tray: the installer only moves it into place and asks it to register.
      const trayStage = path.join(tmp, "tray-stage");
      mkdirSync(trayStage, { recursive: true });
      writeFileSync(path.join(trayStage, "vorteo-node-tray"), "#!/bin/sh\nexit 0\n", {
        mode: 0o755,
      });
      const trayArchive = path.join(payloadDir, trayAsset);
      execFileSync("tar", ["-czf", trayArchive, "-C", trayStage, "vorteo-node-tray"]);
      const trayDigest = sha256File(trayArchive);
      writeFileSync(path.join(payloadDir, "VERSION"), `${pinnedVersion}\n`);
      const writeSums = (trayHash) =>
        writeFileSync(
          path.join(payloadDir, "SHA256SUMS.txt"),
          `${binDigest}  ${assetName}\n${trayHash}  ${trayAsset}\n`,
        );

      let port = 19460;
      const install = async (name, extra) => {
        const stateDir = path.join(tmp, name, "state");
        const binDir = path.join(tmp, name, "bin");
        mkdirSync(binDir, { recursive: true });
        port += 1;
        await execFileAsync(
          "bash",
          [
            INSTALL_SCRIPT,
            "--payload-dir",
            payloadDir,
            "--version",
            pinnedVersion,
            "--profile",
            "full-user",
            "--listen",
            `127.0.0.1:${port}`,
            "--state",
            stateDir,
            "--bin",
            path.join(binDir, "vorteo-node"),
            "--no-service",
            ...extra,
          ],
          { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: path.join(tmp, name) } },
        );
        return {
          daemon: existsSync(path.join(stateDir, "config.json")),
          // Installed and recorded as a release's app, which is what lets updates manage it.
          tray:
            existsSync(path.join(stateDir, "tray", "vorteo-node-tray")) &&
            existsSync(path.join(stateDir, "companion-managed.json")),
        };
      };

      writeSums(trayDigest);
      // Verified and asked for: installed. Not asked for: not installed.
      assert.deepEqual(await install("asked", ["--tray"]), { daemon: true, tray: true });
      assert.deepEqual(await install("not-asked", []), { daemon: true, tray: false });
      // A pin vouches for the daemon binary only, so the tray is left out.
      assert.deepEqual(await install("pinned", ["--tray", "--sha256", binDigest]), {
        daemon: true,
        tray: false,
      });
      // A tray that fails its checksum is skipped; the daemon install still succeeds.
      writeSums("0".repeat(64));
      assert.deepEqual(await install("bad-sum", ["--tray"]), { daemon: true, tray: false });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  },
);
