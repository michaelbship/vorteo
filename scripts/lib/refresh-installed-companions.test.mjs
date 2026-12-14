import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  refreshHostMaintenanceSkill,
  refreshInstalledCompanions,
  refreshInstalledPreviewBrokers,
  refreshReleaseCompanions,
} from "./refresh-installed-companions.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const sandboxes = [];

after(() => {
  for (const dir of sandboxes) rmSync(dir, { recursive: true, force: true });
});

function sandbox() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "vorteo-companions-"));
  sandboxes.push(dir);
  return dir;
}

function writeFile(file, content, mode = 0o700) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content, "utf8");
  chmodSync(file, mode);
}

function makeFakeRelease(dir, version = "v2") {
  const tailscaleDir = path.join(dir, "docker", "tailscale");
  mkdirSync(tailscaleDir, { recursive: true });
  for (const realHelper of ["refresh_broker_consumers.py", "channel_identity.py"]) {
    writeFile(
      path.join(tailscaleDir, realHelper),
      readFileSync(path.join(repoRoot, "docker", "tailscale", realHelper), "utf8"),
      0o700,
    );
  }
  for (const py of [
    "https_broker.py",
    "host_config.py",
    "launch_agent.py",
    "https-preview.py",
    "uninstall-https-broker.py",
  ]) {
    writeFile(path.join(tailscaleDir, py), `# ${py} ${version}\n`, 0o700);
  }
  for (const js of ["paseo-preview.mjs", "preview-broker-client.mjs"]) {
    writeFile(path.join(tailscaleDir, js), `// ${js} ${version}\n`, 0o700);
  }
  writeFile(path.join(tailscaleDir, "AGENT-INSTRUCTIONS.md"), `# Instructions ${version}\n`, 0o644);
  writeFile(
    path.join(dir, "scripts", "installation-skills", "installation-maintenance", "SKILL.md"),
    `# Maintenance ${version}\nRun: \`INSTALLATION_CLIENT_COMMAND\`\nSettings: INSTALLATION_SETTINGS_URL\n`,
    0o644,
  );
  return dir;
}

function makeInstalledNativeBroker(brokerDir, homeDir) {
  mkdirSync(brokerDir, { recursive: true, mode: 0o700 });
  writeFile(
    path.join(brokerDir, "host-config.json"),
    JSON.stringify({ runtime: "native", deployment: brokerDir }),
    0o600,
  );
  for (const name of [
    "https_broker.py",
    "channel_identity.py",
    "host_config.py",
    "launch_agent.py",
    "https-preview.py",
    "uninstall-https-broker.py",
    "paseo-preview.mjs",
    "preview-broker-client.mjs",
  ]) {
    writeFile(path.join(brokerDir, name), `# old ${name}\n`, 0o700);
  }
  writeFile(
    path.join(homeDir, ".local", "share", "paseo-preview", "https", "installed.json"),
    JSON.stringify({ version: 1, deployment: brokerDir }),
    0o600,
  );
  writeFile(
    path.join(homeDir, ".config", "paseo-preview", "AGENTS.md"),
    "# old instructions\n",
    0o644,
  );
}

describe("refresh-installed-companions", () => {
  test("refreshes native preview broker and Host maintenance skill with backups", () => {
    const dir = sandbox();
    const home = path.join(dir, "home");
    const hostRoot = path.join(dir, "vorteo", "host");
    const release = makeFakeRelease(path.join(hostRoot, "releases", "rev2"), "v2");
    const hostLink = path.join(hostRoot, "releases", "host-current");
    symlinkSync(release, hostLink);

    const brokerDir = path.join(hostRoot, "preview-broker");
    makeInstalledNativeBroker(brokerDir, home);

    writeFile(
      path.join(hostRoot, "host-agent.json"),
      JSON.stringify({
        origin: "http://127.0.0.1:44444",
        publicOrigin: "https://host.example.ts.net:44444",
        token: "secret",
        kind: "host-agent",
      }),
      0o600,
    );
    const oldSkill =
      "# Old skill\n`'/usr/local/bin/node' '/old/release/scripts/installation-agent.mjs' --config '/x'`\n";
    const skillPath = path.join(hostRoot, "skills", "installation-maintenance", "SKILL.md");
    writeFile(skillPath, oldSkill, 0o600);

    const result = refreshInstalledCompanions({
      release,
      home,
      hostRoot,
      hostReleaseLink: hostLink,
      node: "/opt/homebrew/bin/node",
    });

    assert.equal(result.brokers.length, 1);
    assert.equal(result.brokers[0].status, "updated");
    assert.equal(
      readFileSync(path.join(brokerDir, "https_broker.py"), "utf8"),
      "# https_broker.py v2\n",
    );
    assert.equal(
      readFileSync(path.join(home, ".config", "paseo-preview", "AGENTS.md"), "utf8"),
      "# Instructions v2\n",
    );

    assert.equal(result.skill.status, "updated");
    assert.equal(result.skill.backup, `${skillPath}.previous`);
    assert.equal(readFileSync(`${skillPath}.previous`, "utf8"), oldSkill);
    const renderedSkill = readFileSync(skillPath, "utf8");
    assert.match(renderedSkill, /# Maintenance v2/);
    assert.match(renderedSkill, /host-current\/scripts\/installation-agent\.mjs/);
    assert.match(
      renderedSkill,
      /https:\/\/host\.example\.ts\.net:44444\/settings\/general\?installation=1/,
    );
    assert.match(result.summary, /Refreshed the installed preview broker/);
    assert.match(result.summary, /Updated the Host maintenance skill/);

    // Second run is idempotent.
    const second = refreshInstalledCompanions({
      release,
      home,
      hostRoot,
      hostReleaseLink: hostLink,
      node: "/opt/homebrew/bin/node",
    });
    assert.equal(second.brokers[0].status, "up-to-date");
    assert.equal(second.skill.status, "up-to-date");
    assert.equal(second.summary, "");
  });

  test("skips broker roots pinned by coordinator previewBroker configuration", () => {
    const dir = sandbox();
    const home = path.join(dir, "home");
    const release = makeFakeRelease(path.join(dir, "release"), "v2");
    const brokerDir = path.join(dir, "pinned-broker");
    makeInstalledNativeBroker(brokerDir, home);

    const brokers = refreshInstalledPreviewBrokers({
      release,
      home,
      coordinatorConfig: {
        previewBroker: { configPaths: [path.join(brokerDir, "host-config.json")] },
      },
    });
    assert.equal(brokers.length, 1);
    assert.equal(brokers[0].status, "skipped-pinned");
    assert.equal(
      readFileSync(path.join(brokerDir, "https_broker.py"), "utf8"),
      "# old https_broker.py\n",
    );
  });

  test("refreshReleaseCompanions discovers installer layout from release path", () => {
    const dir = sandbox();
    const home = path.join(dir, "home");
    const installRoot = path.join(dir, "vorteo");
    const hostRoot = path.join(installRoot, "host");
    const release = makeFakeRelease(path.join(hostRoot, "releases", "rev3"), "v3");
    const hostLink = path.join(hostRoot, "releases", "host-current");
    symlinkSync(release, hostLink);

    const brokerDir = path.join(hostRoot, "preview-broker");
    makeInstalledNativeBroker(brokerDir, home);
    writeFile(
      path.join(installRoot, "state", "install.json"),
      JSON.stringify({
        plan: {
          paths: { host: hostRoot, hostReleaseLink: hostLink },
          executables: { node: process.execPath },
        },
      }),
      0o600,
    );

    const result = refreshReleaseCompanions({ release, home });
    assert.equal(result.brokers.length, 1);
    assert.equal(result.brokers[0].status, "updated");
    assert.equal(
      readFileSync(path.join(brokerDir, "https_broker.py"), "utf8"),
      "# https_broker.py v3\n",
    );
  });

  test("refreshHostMaintenanceSkill returns absent cleanly when no skill exists", () => {
    const dir = sandbox();
    const release = makeFakeRelease(path.join(dir, "release"), "v2");
    assert.deepEqual(
      refreshHostMaintenanceSkill({ release, hostRoot: path.join(dir, "missing") }),
      { status: "absent" },
    );
  });
});
