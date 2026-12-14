import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
    assert.equal(existsSync(path.join(stateDir, "releases", pinnedVersion, "vorteo-worker")), true);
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
