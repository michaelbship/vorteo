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
  refreshInstalledCompanionsAsync,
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

function makeFakeRelease(dir, version = "26.12.1402") {
  const tailscaleDir = path.join(dir, "docker", "tailscale");
  mkdirSync(tailscaleDir, { recursive: true });
  writeFile(path.join(dir, "package.json"), JSON.stringify({ version }), 0o644);
  for (const realHelper of [
    "refresh_broker_consumers.py",
    "channel_identity.py",
    "host_config.py",
  ]) {
    writeFile(
      path.join(tailscaleDir, realHelper),
      readFileSync(path.join(repoRoot, "docker", "tailscale", realHelper), "utf8"),
      0o700,
    );
  }
  for (const py of [
    "https_broker.py",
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

function makeInstalledNativeBroker(brokerDir, homeDir, overrides = {}) {
  mkdirSync(brokerDir, { recursive: true, mode: 0o700 });
  writeFile(
    path.join(brokerDir, "host-config.json"),
    JSON.stringify({
      runtime: "native",
      deployment: brokerDir,
      daemonHome: overrides.daemonHome ?? path.join(path.dirname(brokerDir), "state", "paseo"),
      cliCommand: overrides.cliCommand ?? ["/usr/local/bin/node", "/usr/local/bin/paseo"],
      tailscale: "/usr/local/bin/tailscale",
    }),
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
  if (overrides.registerGlobalMarker !== false) {
    writeFile(
      path.join(homeDir, ".local", "share", "paseo-preview", "https", "installed.json"),
      JSON.stringify({ version: 1, deployment: brokerDir }),
      0o600,
    );
  }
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
    const release = makeFakeRelease(path.join(hostRoot, "releases", "rev2"), "26.12.1402");
    const hostLink = path.join(hostRoot, "releases", "host-current");
    symlinkSync(release, hostLink);

    const brokerDir = path.join(hostRoot, "preview-broker");
    makeInstalledNativeBroker(brokerDir, home);

    writeFile(
      path.join(hostRoot, "host-agent.json"),
      JSON.stringify({
        origin: "http://127.0.0.1:44444",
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
      coordinatorConfig: { public: { origin: "https://host.example.ts.net:44444" } },
    });

    assert.equal(result.brokers.length, 1);
    assert.equal(result.brokers[0].status, "updated");
    assert.equal(
      readFileSync(path.join(brokerDir, "https_broker.py"), "utf8"),
      "# https_broker.py 26.12.1402\n",
    );
    assert.equal(
      readFileSync(path.join(home, ".config", "paseo-preview", "AGENTS.md"), "utf8"),
      "# Instructions 26.12.1402\n",
    );

    assert.equal(result.skill.status, "updated");
    assert.equal(result.skill.backup, `${skillPath}.previous`);
    assert.equal(readFileSync(`${skillPath}.previous`, "utf8"), oldSkill);
    const renderedSkill = readFileSync(skillPath, "utf8");
    assert.match(renderedSkill, /# Maintenance 26\.12\.1402/);
    assert.match(renderedSkill, /host-current\/scripts\/installation-agent\.mjs/);
    // Prefers coordinatorConfig.public.origin over local 127.0.0.1 client.origin.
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
      coordinatorConfig: { public: { origin: "https://host.example.ts.net:44444" } },
    });
    assert.equal(second.brokers[0].status, "up-to-date");
    assert.equal(second.skill.status, "up-to-date");
    assert.equal(second.summary, "");
  });

  test("skips broker roots pinned by coordinator previewBroker configuration", () => {
    const dir = sandbox();
    const home = path.join(dir, "home");
    const release = makeFakeRelease(path.join(dir, "release"), "26.12.1402");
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

  test("fails closed when coordinatorConfigFile is named but unreadable", () => {
    const dir = sandbox();
    const home = path.join(dir, "home");
    const hostRoot = path.join(dir, "vorteo", "host");
    const release = makeFakeRelease(path.join(hostRoot, "releases", "rev2"), "26.12.1402");
    const brokerDir = path.join(hostRoot, "preview-broker");
    makeInstalledNativeBroker(brokerDir, home);
    const brokenConfig = path.join(hostRoot, "coordinator.json");
    writeFile(brokenConfig, "{not-valid-json", 0o600);

    const result = refreshInstalledCompanions({
      release,
      home,
      hostRoot,
      coordinatorConfigFile: brokenConfig,
    });
    assert.equal(result.brokers.length, 1);
    assert.equal(result.brokers[0].status, "skipped-unreadable-config");
    assert.equal(
      readFileSync(path.join(brokerDir, "https_broker.py"), "utf8"),
      "# old https_broker.py\n",
    );
  });

  test("never throws even when coordinatorConfig contains malformed non-iterable pin fields", () => {
    const dir = sandbox();
    const home = path.join(dir, "home");
    const hostRoot = path.join(dir, "vorteo", "host");
    const release = makeFakeRelease(path.join(hostRoot, "releases", "rev2"), "26.12.1402");
    const brokerDir = path.join(hostRoot, "preview-broker");
    makeInstalledNativeBroker(brokerDir, home);

    const result = refreshInstalledCompanions({
      release,
      home,
      hostRoot,
      coordinatorConfig: {
        previewBrokerDeployment: { roots: "not-an-array" },
        previewBroker: { configPaths: 42 },
      },
    });
    assert.equal(result.brokers.length, 1);
    assert.equal(result.brokers[0].status, "updated");
  });

  test("does not overwrite a global preview broker belonging to another installation", () => {
    const dir = sandbox();
    const home = path.join(dir, "home");
    const otherInstallBroker = path.join(dir, "other-install", "host", "preview-broker");
    makeInstalledNativeBroker(otherInstallBroker, home, {
      daemonHome: path.join(dir, "other-install", "host", "state", "paseo"),
      cliCommand: [
        "/usr/local/bin/node",
        path.join(dir, "other-install", "host", "releases", "host-current", "cli"),
      ],
    });

    const thisHostRoot = path.join(dir, "this-install", "host");
    const thisRelease = makeFakeRelease(path.join(thisHostRoot, "releases", "rev2"), "26.12.1402");

    const result = refreshInstalledCompanions({
      release: thisRelease,
      home,
      installRoot: path.join(dir, "this-install"),
      hostRoot: thisHostRoot,
      hostHome: path.join(thisHostRoot, "state", "paseo"),
    });
    assert.equal(result.brokers.length, 1);
    assert.equal(result.brokers[0].status, "skipped-other-installation");
    assert.match(result.summary, /belongs to another installation/);
    assert.equal(
      readFileSync(path.join(otherInstallBroker, "https_broker.py"), "utf8"),
      "# old https_broker.py\n",
    );
  });

  test("refuses to downgrade an installed broker from a newer release version", () => {
    const dir = sandbox();
    const home = path.join(dir, "home");
    const hostRoot = path.join(dir, "vorteo", "host");
    const newerRelease = makeFakeRelease(path.join(hostRoot, "releases", "rev3"), "26.12.1405");
    const olderRelease = makeFakeRelease(path.join(hostRoot, "releases", "rev1"), "26.12.1401");
    const brokerDir = path.join(hostRoot, "preview-broker");
    makeInstalledNativeBroker(brokerDir, home);

    const first = refreshInstalledCompanions({ release: newerRelease, home, hostRoot });
    assert.equal(first.brokers[0].status, "updated");
    const second = refreshInstalledCompanions({ release: olderRelease, home, hostRoot });
    assert.equal(second.brokers[0].status, "skipped-newer-installed");
    assert.match(second.summary, /Kept newer installed preview broker/);
    assert.equal(
      readFileSync(path.join(brokerDir, "https_broker.py"), "utf8"),
      "# https_broker.py 26.12.1405\n",
    );
  });

  test("refreshInstalledCompanionsAsync refreshes asynchronously without blocking", async () => {
    const dir = sandbox();
    const home = path.join(dir, "home");
    const hostRoot = path.join(dir, "vorteo", "host");
    const release = makeFakeRelease(path.join(hostRoot, "releases", "rev2"), "26.12.1402");
    const brokerDir = path.join(hostRoot, "preview-broker");
    makeInstalledNativeBroker(brokerDir, home);

    const result = await refreshInstalledCompanionsAsync({ release, home, hostRoot });
    assert.equal(result.brokers.length, 1);
    assert.equal(result.brokers[0].status, "updated");
  });

  test("refreshReleaseCompanions discovers installer layout from release path", () => {
    const dir = sandbox();
    const home = path.join(dir, "home");
    const installRoot = path.join(dir, "vorteo");
    const hostRoot = path.join(installRoot, "host");
    const release = makeFakeRelease(path.join(hostRoot, "releases", "rev3"), "26.12.1403");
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
      "# https_broker.py 26.12.1403\n",
    );
  });

  test("refreshReleaseCompanions fails closed when install plan points at an unreadable coordinator config", () => {
    const dir = sandbox();
    const home = path.join(dir, "home");
    const installRoot = path.join(dir, "vorteo");
    const hostRoot = path.join(installRoot, "host");
    const release = makeFakeRelease(path.join(hostRoot, "releases", "rev3"), "26.12.1403");
    const hostLink = path.join(hostRoot, "releases", "host-current");
    symlinkSync(release, hostLink);

    const brokerDir = path.join(hostRoot, "preview-broker");
    makeInstalledNativeBroker(brokerDir, home);
    const brokenCoordinator = path.join(hostRoot, "coordinator.json");
    writeFile(brokenCoordinator, "{not-valid-json", 0o600);
    writeFile(
      path.join(installRoot, "state", "install.json"),
      JSON.stringify({
        plan: {
          paths: {
            host: hostRoot,
            hostReleaseLink: hostLink,
            coordinatorConfig: brokenCoordinator,
          },
          executables: { node: process.execPath },
        },
      }),
      0o600,
    );

    const result = refreshReleaseCompanions({ release, home });
    assert.equal(result.brokers.length, 1);
    assert.equal(result.brokers[0].status, "skipped-unreadable-config");
    assert.match(result.summary, /coordinator configuration could not be read/);
    assert.equal(
      readFileSync(path.join(brokerDir, "https_broker.py"), "utf8"),
      "# old https_broker.py\n",
    );
  });

  test("refreshHostMaintenanceSkill returns absent cleanly when no skill exists", () => {
    const dir = sandbox();
    const release = makeFakeRelease(path.join(dir, "release"), "26.12.1402");
    assert.deepEqual(
      refreshHostMaintenanceSkill({ release, hostRoot: path.join(dir, "missing") }),
      { status: "absent" },
    );
  });
});
