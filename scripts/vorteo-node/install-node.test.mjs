import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const INSTALL_SCRIPT = path.join(REPO_ROOT, "scripts/vorteo-node/install-node.sh");
const GO_MODULE_DIR = path.join(REPO_ROOT, "tools/vorteo-node");

test("install-node.sh honours scoped-user CLI flags and fails closed on missing roots or unknown flags", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "vorteo-install-node-test-"));
  try {
    const builtBin = path.join(tmp, "vorteo-worker-bin");
    execFileSync("go", ["build", "-o", builtBin, "./cmd/vorteo-node"], {
      cwd: GO_MODULE_DIR,
      stdio: "pipe",
    });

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
            "--binary",
            builtBin,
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

    // 3. Installs with scoped-user, explicit roots, listen address, and creates both symlinks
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
        "--binary",
        builtBin,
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
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
