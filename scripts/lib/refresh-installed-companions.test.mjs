import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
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

/**
 * The installation this refresher did nothing for, as it was read on 2026-12-15: converted
 * that day from Host source updates, so the Host runs through `releases/host-current` while
 * the abandoned `current` link still selects an older release. Two brokers: the native one
 * the channel marker names, whose daemon CLI still goes through `current`, and the Dev
 * container's. One `previewBrokerDeployment` pin names both folders and no `previewBroker`
 * exists. `pinnedTo` places the pin's code: "reviewed-update", a folder no release link
 * selects, as found, or "installed-release" for a pin the coordinator can still run.
 * `previewBroker` adds that record from the same code, with the digests of the installed
 * files. `fenced` leaves the fence a channel rebind writes beside the broker's configuration.
 */
function reportedMachine(dir, { pinnedTo, previewBroker = false, fenced = false }) {
  const home = path.join(realpathSync(dir), "Users", "vtn");
  const share = path.join(home, ".local", "share");
  const installRoot = path.join(share, "vorteo-host");
  const releases = path.join(installRoot, "releases");
  const release = makeFakeRelease(path.join(releases, "b".repeat(40)), "26.12.1506");
  const abandoned = makeFakeRelease(path.join(releases, "a".repeat(40)), "26.12.1400");
  const cli = path.join("packages", "cli", "bin", "paseo");
  for (const folder of [release, abandoned]) writeFile(path.join(folder, cli), "#!/bin/sh\n");
  const hostReleaseLink = path.join(releases, "host-current");
  const coordinatorReleaseLink = path.join(releases, "coordinator-current");
  const oldLink = path.join(installRoot, "current");
  symlinkSync(release, hostReleaseLink);
  symlinkSync(release, coordinatorReleaseLink);
  symlinkSync(abandoned, oldLink);
  const hostHome = path.join(installRoot, "state", "host");
  mkdirSync(hostHome, { recursive: true });

  const node = "/usr/local/bin/node";
  const channel = path.join(share, "paseo-preview", "https");
  const channelIdentities = {};
  for (const name of ["", "inbox", "receipts", "origins"]) {
    mkdirSync(path.join(channel, name), { recursive: true, mode: 0o700 });
    const info = statSync(path.join(channel, name));
    channelIdentities[name] = [info.dev, info.ino];
  }
  const nativeBroker = path.join(share, "vorteo-native-preview");
  const cliCommand = [node, path.join(oldLink, cli)];
  const nativeConfig = {
    runtime: "native",
    deployment: nativeBroker,
    daemonHome: hostHome,
    cliCommand,
    tailscale: "/usr/local/bin/tailscale",
    channel,
    brokerLabel: `local.paseo.https-preview-broker.${"d322".repeat(4)}`,
    workspacePolicy: "registered",
    allowedRoots: [],
    approvedWorkspaces: {},
    accessScope: { devices: 2 },
    packetFilterHash: "f".repeat(64),
    hostname: "host.example.ts.net",
    nodeId: "n1",
    channelIdentities,
    reservedPorts: [443, 6767],
    portStart: 32768,
    portEnd: 60999,
    restoreAfterRestart: false,
  };
  makeInstalledNativeBroker(nativeBroker, home, { registerGlobalMarker: false });
  writeFile(path.join(nativeBroker, "host-config.json"), JSON.stringify(nativeConfig), 0o600);
  if (fenced) writeFile(path.join(nativeBroker, "https-broker-rebind.pending.json"), "{}", 0o600);
  const ledger = JSON.stringify({ version: 1, entries: { legacy: { desired: "stopped" } } });
  writeFile(path.join(nativeBroker, "https-broker-ledger.json"), ledger, 0o600);
  const marker = {
    version: 1,
    deployment: nativeBroker,
    cliCommand,
    daemonHome: hostHome,
    helperCommand: [node, path.join(nativeBroker, "paseo-preview.mjs")],
  };
  const markerFile = path.join(channel, "installed.json");
  writeFile(markerFile, JSON.stringify(marker), 0o600);
  // The 2026-11-23 broker publishes a status without capabilities.
  const statusFile = path.join(channel, "preview-status.json");
  writeFile(statusFile, JSON.stringify({ version: 1, publishedAt: Date.now() / 1000 }), 0o644);

  const devBroker = path.join(share, "paseo-experimental", "aubrey");
  const devConfig = JSON.stringify({
    deployment: devBroker,
    container: "paseo-aubrey",
    docker: "/usr/local/bin/docker",
    context: "desktop-linux",
  });
  writeFile(path.join(devBroker, "host-config.json"), devConfig, 0o600);
  writeFile(path.join(devBroker, "https_broker.py"), "# old dev\n");

  const code =
    pinnedTo === "installed-release"
      ? release
      : path.join(releases, "reviewed-updates", "46c344e0-0000-4000-8000-000000000000");
  const file = (relative) => ({ path: path.join(code, relative), sha256: "0".repeat(64) });
  if (pinnedTo !== "installed-release")
    writeFile(file("docker/tailscale/broker_deployment_worker.py").path, "# reviewed worker\n");
  const coordinatorConfig = {
    public: { installationId: "00000000-0000-4000-8000-0000000000aa", origin: "https://host" },
    deployment: {
      installRoot,
      hostHome,
      hostReleaseLink,
      coordinator: { releaseLink: coordinatorReleaseLink },
    },
    previewBrokerDeployment: {
      roots: [nativeBroker, devBroker],
      containerId: "c".repeat(64),
      worker: file("docker/tailscale/broker_deployment_worker.py"),
      nativeInspector: file("scripts/inspect-coordinator-process.py"),
      modules: [file("docker/tailscale/broker_deployment.py")],
      scope: { path: path.join(installRoot, "state", "broker-scope.json"), sha256: "1".repeat(64) },
      evidenceRoot: path.join(installRoot, "state", "broker-evidence"),
      recovery: { node: { path: node, sha256: "2".repeat(64) } },
    },
    ...(previewBroker
      ? {
          previewBroker: {
            configPaths: [nativeBroker, devBroker].map((root) =>
              path.join(root, "host-config.json"),
            ),
            consumerFiles: ["https_broker.py", "host_config.py", "channel_identity.py"].map(
              (name) => ({ path: path.join(nativeBroker, name), sha256: "3".repeat(64) }),
            ),
            worker: file("docker/tailscale/broker_rebind.py"),
            identityModule: file("docker/tailscale/channel_identity.py"),
          },
        }
      : {}),
  };
  const coordinatorConfigFile = path.join(installRoot, "coordinator.json");
  const coordinatorConfigText = `${JSON.stringify(coordinatorConfig, null, 2)}\n`;
  writeFile(coordinatorConfigFile, coordinatorConfigText, 0o600);
  return {
    options: {
      release,
      home,
      installRoot,
      hostRoot: installRoot,
      hostHome,
      hostReleaseLink,
      node,
      coordinatorConfigFile,
      verifyTimeoutMs: 0,
    },
    node,
    nativeBroker,
    nativeConfig,
    devBroker,
    devConfig,
    marker,
    markerFile,
    statusFile,
    ledger,
    currentCli: path.join(hostReleaseLink, cli),
    coordinatorConfigFile,
    coordinatorConfigText,
  };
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
    // This broker names no status channel, so the refresh cannot be confirmed and says so.
    assert.match(result.summary, /Replaced the preview broker's files in .*could not confirm/);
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

    // A pin whose worker cannot be read is never shown to be stale, so it still holds.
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

  test("a stale pin does not hold the native broker back, and the Dev broker is named and left alone", async () => {
    const box = reportedMachine(sandbox(), { pinnedTo: "reviewed-update" });
    // The broker's next launchd run, which this test stands in for.
    const brokerRun = setTimeout(() => {
      writeFile(
        box.statusFile,
        JSON.stringify({
          version: 1,
          publishedAt: Date.now() / 1000,
          capabilities: { retire: true },
        }),
        0o644,
      );
    }, 400);
    const result = await refreshInstalledCompanionsAsync({
      ...box.options,
      verifyTimeoutMs: 20_000,
    });
    clearTimeout(brokerRun);

    assert.equal(result.brokers.length, 2);
    const native = result.brokers.find((entry) => entry.root === box.nativeBroker);
    const dev = result.brokers.find((entry) => entry.root === box.devBroker);
    assert.equal(native.status, "updated");
    assert.equal(native.verification.status, "confirmed");
    assert.equal(native.stalePin.key, "previewBrokerDeployment");
    assert.equal(native.warning, false);
    assert.match(native.message, /^Refreshed the preview broker in .*; it reports retire\./);
    assert.match(native.message, /previewBrokerDeployment record names code outside/);
    assert.equal(
      readFileSync(path.join(box.nativeBroker, "https_broker.py"), "utf8"),
      "# https_broker.py 26.12.1506\n",
    );
    // The pin, with its allowlisted roots and scope, is exactly as the coordinator recorded it.
    assert.equal(readFileSync(box.coordinatorConfigFile, "utf8"), box.coordinatorConfigText);

    // The broker and the helper leave the abandoned Host link for the one in use.
    const config = JSON.parse(
      readFileSync(path.join(box.nativeBroker, "host-config.json"), "utf8"),
    );
    assert.deepEqual(config, { ...box.nativeConfig, cliCommand: [box.node, box.currentCli] });
    const marker = JSON.parse(readFileSync(box.markerFile, "utf8"));
    assert.deepEqual(marker, { ...box.marker, cliCommand: [box.node, box.currentCli] });
    assert.match(native.message, new RegExp(`now runs through ${box.currentCli} instead of`));

    // The ledger is untouched, and a copy sits beside the previous code.
    const ledger = readFileSync(path.join(box.nativeBroker, "https-broker-ledger.json"), "utf8");
    assert.equal(ledger, box.ledger);
    assert.equal(path.dirname(native.ledgerBackup), native.backup);
    assert.equal(readFileSync(native.ledgerBackup, "utf8"), box.ledger);

    assert.equal(dev.status, "skipped-legacy-dev");
    // Named in the step's line, and not a warning: nothing is wrong and nothing is to do.
    assert.equal(dev.warning, false);
    assert.match(
      dev.message,
      /serves the legacy Dev container paseo-aubrey; not updated; it is retired with the Dev container/,
    );
    assert.equal(readFileSync(path.join(box.devBroker, "https_broker.py"), "utf8"), "# old dev\n");
    assert.equal(readFileSync(path.join(box.devBroker, "host-config.json"), "utf8"), box.devConfig);

    // Nothing is silent: both folders are in the line an upgrade prints.
    assert.ok(result.summary.includes(box.nativeBroker) && result.summary.includes(box.devBroker));
    assert.deepEqual(result.warnings, []);
  });

  test("a stale previewBroker pin still holds, because the coordinator checks the installed files against it", () => {
    const box = reportedMachine(sandbox(), { pinnedTo: "reviewed-update", previewBroker: true });
    const result = refreshInstalledCompanions(box.options);

    const native = result.brokers.find((entry) => entry.root === box.nativeBroker);
    assert.equal(native.status, "skipped-pinned");
    assert.equal(native.pin, "previewBroker");
    assert.equal(native.stale, true);
    assert.match(native.message, /pins the digests of its installed files/);
    assert.match(
      native.message,
      /request-broker-consumer-deployment, then request-coordinator-settings/,
    );
    for (const name of ["https_broker.py", "host_config.py", "channel_identity.py"])
      assert.equal(readFileSync(path.join(box.nativeBroker, name), "utf8"), `# old ${name}\n`);
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(box.nativeBroker, "host-config.json"), "utf8")),
      box.nativeConfig,
    );
    assert.deepEqual(result.warnings, [native.message]);
  });

  test("a fenced broker is refreshed, keeps its configuration byte for byte, and the abandoned link is reported", () => {
    const box = reportedMachine(sandbox(), { pinnedTo: "reviewed-update", fenced: true });
    const result = refreshInstalledCompanions(box.options);

    const native = result.brokers.find((entry) => entry.root === box.nativeBroker);
    assert.equal(native.status, "updated");
    assert.equal(native.cliCommandHeld.reason, "fenced");
    assert.equal(
      readFileSync(path.join(box.nativeBroker, "host-config.json"), "utf8"),
      JSON.stringify(box.nativeConfig),
    );
    assert.deepEqual(JSON.parse(readFileSync(box.markerFile, "utf8")), box.marker);
    assert.equal(native.warning, true);
    assert.match(native.message, /still runs through .*current\/packages\/cli\/bin\/paseo/);
    assert.match(native.message, /No tracked operation rewrites a fenced configuration yet/);
  });

  test("an installation whose coordinator release cannot be resolved keeps every pin", () => {
    const box = reportedMachine(sandbox(), { pinnedTo: "reviewed-update" });
    const result = refreshInstalledCompanions({
      ...box.options,
      coordinatorReleaseLink: path.join(box.options.installRoot, "releases", "missing"),
    });
    const native = result.brokers.find((entry) => entry.root === box.nativeBroker);
    assert.equal(native.status, "skipped-pinned");
    assert.equal(native.stale, false);
  });

  test("a live pin keeps the native broker as reviewed and names the tracked next step", () => {
    const box = reportedMachine(sandbox(), { pinnedTo: "installed-release" });
    const result = refreshInstalledCompanions(box.options);

    const native = result.brokers.find((entry) => entry.root === box.nativeBroker);
    assert.equal(native.status, "skipped-pinned");
    assert.equal(native.pin, "previewBrokerDeployment");
    assert.match(
      native.message,
      /pins it to reviewed code in a release this installation still runs/,
    );
    assert.match(native.message, /request-broker-consumer-deployment/);
    assert.equal(
      readFileSync(path.join(box.nativeBroker, "https_broker.py"), "utf8"),
      "# old https_broker.py\n",
    );
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(box.nativeBroker, "host-config.json"), "utf8")),
      box.nativeConfig,
    );
    assert.equal(readFileSync(box.coordinatorConfigFile, "utf8"), box.coordinatorConfigText);
    assert.deepEqual(result.warnings, [native.message]);
    assert.ok(result.summary.includes(box.nativeBroker) && result.summary.includes(box.devBroker));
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
    assert.match(result.summary, /belong to another installation/);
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
    assert.match(second.summary, /Kept the preview broker in .* newer than 26\.12\.1401/);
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
