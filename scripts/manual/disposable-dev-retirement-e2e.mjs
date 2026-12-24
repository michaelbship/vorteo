#!/usr/bin/env node
/**
 * Manual end-to-end acceptance script for legacy Dev container retirement.
 * Runs completely outside CI against a disposable installation root under /tmp,
 * a throwaway Docker Compose container, and an isolated loopback Host daemon.
 * Never reads, modifies, or restarts any real Host/Dev installation.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Scrub inherited Host/Dev installation environment variables so the isolated daemon
// never reads or contacts any real Host coordinator or configuration.
for (const key of Object.keys(process.env)) {
  if (key.startsWith("VORTEO_") || key.startsWith("PASEO_")) {
    delete process.env[key];
  }
}

const { InstallationSettingsSnapshotSchema } = await import(
  path.join(repoRoot, "packages/protocol/dist/installation-settings.js")
);
const { createDevEnvironmentLifecycle } = await import(
  path.join(
    repoRoot,
    "packages/server/dist/server/server/execution-installation/dev-environment-lifecycle.js",
  )
);
const { createPaseoDaemon } = await import(
  path.join(repoRoot, "packages/server/dist/server/server/bootstrap.js")
);
const { BuiltinPluginLoader } = await import(
  path.join(repoRoot, "packages/server/dist/server/server/plugins/builtin/index.js")
);
const { AgentStorage } = await import(
  path.join(repoRoot, "packages/server/dist/server/server/agent/agent-storage.js")
);
const { claudeProjectDirName } = await import(
  path.join(repoRoot, "packages/server/dist/server/server/agent/providers/claude/project-dir.js")
);
const { MessageQueueStore } = await import(
  path.join(repoRoot, "packages/server/dist/server/server/message-queue/store.js")
);

function queueRecordFileName(agentId) {
  return `${createHash("sha256").update(agentId).digest("hex")}.json`;
}
const { ScheduleStore } = await import(
  path.join(repoRoot, "packages/server/dist/server/server/schedule/store.js")
);
const { FileBackedProjectRegistry, FileBackedWorkspaceRegistry } = await import(
  path.join(repoRoot, "packages/server/dist/server/server/workspace-registry.js")
);
const { DEV_REGISTRY_IMPORT_FILENAME, DEV_REGISTRY_IMPORT_RECEIPT_FILENAME } = await import(
  path.join(
    repoRoot,
    "packages/server/dist/server/server/migrations/dev-registry-import.migration.js",
  )
);
const { resolveProjectsFolderConfig } = await import(
  path.join(repoRoot, "packages/server/dist/server/server/projects-folder.js")
);
const { default: pino } = await import(path.join(repoRoot, "node_modules/pino/pino.js"));

async function runCmd(cmd, args, options = {}) {
  const { stdout } = await execFileAsync(cmd, args, {
    maxBuffer: 10 * 1024 * 1024,
    timeout: 60_000,
    ...options,
  });
  return stdout.trim();
}

async function snapshotRealDevContainers() {
  const out = await runCmd("docker", [
    "ps",
    "-a",
    "--filter",
    "label=com.docker.compose.service=paseo",
    "--format",
    "{{.ID}}|{{.Names}}|{{.Image}}|{{.State}}",
  ]);
  return out
    .split("\n")
    .filter((line) => line && !line.includes("vorteo-disposable-e2e-"))
    .sort();
}

function makeStoredAgent(id, cwd, title, extra = {}) {
  const now = "2026-12-10T10:00:00.000Z";
  return {
    id,
    provider: "claude",
    cwd,
    title,
    createdAt: now,
    updatedAt: now,
    lastUserMessageAt: now,
    labels: {},
    config: { modeId: "default" },
    ...extra,
  };
}

function createRecordingFakeProvider(providerId, recordedCalls) {
  const capabilities = {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: true,
    supportsMcpServers: false,
    supportsModelSelection: true,
    supportsThinkingSelection: false,
    supportsInterrupt: true,
    supportsSlashCommands: false,
  };

  function makeSession(sessionId, config, launchContext, kind) {
    const listeners = new Set();
    const emit = (event) => {
      for (const cb of listeners) cb(event);
    };
    const extractPromptText = (prompt) => {
      if (typeof prompt === "string") return prompt;
      if (Array.isArray(prompt)) {
        return prompt.map((p) => (typeof p === "string" ? p : (p?.text ?? ""))).join("");
      }
      return String(prompt ?? "");
    };
    const recordPrompt = (method, prompt) => {
      const promptText = extractPromptText(prompt);
      recordedCalls.push({
        method,
        kind,
        provider: providerId,
        agentId: launchContext?.agentId ?? null,
        sessionId,
        cwd: config.cwd,
        prompt: promptText,
      });
    };
    return {
      provider: providerId,
      id: sessionId,
      capabilities,
      subscribe(cb) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      async *streamHistory() {},
      async run(prompt) {
        recordPrompt("run", prompt);
        const turnId = randomUUID();
        emit({ type: "turn_started", provider: providerId, turnId });
        emit({ type: "turn_completed", provider: providerId, turnId });
        return { sessionId, finalText: "ok", events: [] };
      },
      async startTurn(prompt) {
        recordPrompt("startTurn", prompt);
        const turnId = randomUUID();
        queueMicrotask(() => {
          emit({ type: "turn_started", provider: providerId, turnId });
          emit({ type: "turn_completed", provider: providerId, turnId });
        });
        return { turnId };
      },
      async getRuntimeInfo() {
        return { provider: providerId, sessionId, model: "haiku", modeId: "default" };
      },
      async getAvailableModes() {
        return [{ id: "default", label: "Default", description: "Default mode" }];
      },
      async getCurrentMode() {
        return "default";
      },
      async setMode() {},
      getPendingPermissions() {
        return [];
      },
      async respondToPermission() {},
      describePersistence() {
        return { provider: providerId, sessionId, metadata: { cwd: config.cwd } };
      },
      async interrupt() {},
      async close() {},
    };
  }

  return {
    provider: providerId,
    capabilities,
    async isAvailable() {
      return true;
    },
    async fetchCatalog() {
      return {
        models: [{ provider: providerId, id: "haiku", label: "Haiku", isDefault: true }],
        modes: [{ id: "default", label: "Default", description: "Default mode" }],
      };
    },
    async createSession(config, launchContext) {
      const sessionId = randomUUID();
      recordedCalls.push({
        method: "createSession",
        provider: providerId,
        agentId: launchContext?.agentId ?? null,
        sessionId,
        cwd: config.cwd,
      });
      return makeSession(sessionId, config, launchContext, "create");
    },
    async resumeSession(handle, overrides, launchContext) {
      const cwd = overrides?.cwd ?? handle?.metadata?.cwd ?? process.cwd();
      recordedCalls.push({
        method: "resumeSession",
        provider: providerId,
        agentId: launchContext?.agentId ?? null,
        sessionId: handle.sessionId,
        cwd,
      });
      return makeSession(
        handle.sessionId,
        { provider: providerId, cwd, ...overrides },
        launchContext,
        "resume",
      );
    },
  };
}

async function startIsolatedHostDaemon(hostHome, staticDir, recordedCalls) {
  const capturedLogs = [];
  const logStream = new Writable({
    write(chunk, _encoding, callback) {
      for (const line of chunk.toString("utf8").split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          capturedLogs.push(JSON.parse(trimmed));
        } catch {
          capturedLogs.push({ raw: trimmed });
        }
      }
      callback();
    },
  });
  const logger = pino({ level: "debug" }, logStream);
  const daemon = await createPaseoDaemon(
    {
      listen: "127.0.0.1:0",
      paseoHome: hostHome,
      staticDir,
      agentStoragePath: path.join(hostHome, "agents"),
      projectsFolder: resolveProjectsFolderConfig({ paseoHome: hostHome, env: {} }),
      corsAllowedOrigins: [],
      hostnames: true,
      mcpEnabled: false,
      mcpDebug: false,
      resumeOnStartup: true,
      resumePrompt: "CONTROL_RESTART_RECOVERY",
      providerOverrides: {
        "claude-account-host-mapped": {
          extends: "claude",
          label: "Disposable Mapped Claude",
          enabled: true,
        },
      },
      agentClients: {
        claude: createRecordingFakeProvider("claude", recordedCalls),
        "claude-account-host-mapped": createRecordingFakeProvider(
          "claude-account-host-mapped",
          recordedCalls,
        ),
      },
      relayEnabled: false,
      relayEndpoint: "relay.paseo.sh:443",
      appBaseUrl: "http://127.0.0.1",
      pluginsEnabled: false,
      systemProjectEnabled: false,
    },
    logger,
    {
      builtinPlugins: new BuiltinPluginLoader(undefined, []),
    },
  );
  await daemon.start();
  return { daemon, capturedLogs };
}

/**
 * Real Dev image mode: `--real-dev-image <image> --node-binary <linux vorteo-node>`.
 *
 * The default run uses a bare placeholder container, so it never exercises a real supervisor, a
 * booting legacy Dev daemon, or conversion to a Node. This mode starts the real Dev image with no
 * network on a throwaway bind-mounted home and drives the lifecycle against it twice:
 *   convert: confirmed stop then copy, a refused conversion when Dev writes after the Host's start,
 *            then a Host-started conversion end to end, logging the migration digest before the
 *            start, after the early legacy stop and after conversion.
 *   remove:  confirmed stop then copy, Dev started and left to boot, removal refused because its
 *            data changed, a second move, then removal.
 * Like the default run it touches only its own temp root, container and recovery image.
 */
async function runRealDevImageMode(image, nodeBinary) {
  const dm = await import(
    path.join(
      repoRoot,
      "packages/server/dist/server/server/execution-installation/dev-migration.js",
    )
  );
  const { devDockerCommand } = await import(
    path.join(
      repoRoot,
      "packages/server/dist/server/server/execution-installation/dev-environment-docker.js",
    )
  );
  const { applyPendingDevRegistryImport } = await import(
    path.join(
      repoRoot,
      "packages/server/dist/server/server/migrations/dev-registry-import.migration.js",
    )
  );
  const SUP = "/etc/personal-tailscale/supervisord.conf";
  const dockerBin = await runCmd("which", ["docker"]);
  const dockerSocket = (
    await runCmd("docker", ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"])
  ).replace(/^unix:\/\//, "");
  const realDevBefore = await snapshotRealDevContainers();
  // The version the Host pins is its source checkout's; each scenario gets a stand-in checkout.
  const pinnedVersion = JSON.parse(
    await readFile(path.join(repoRoot, "packages/server/package.json"), "utf8"),
  ).version;
  const versionOut = await runCmd("file", [nodeBinary]);
  assert.match(versionOut, /ELF 64-bit.*(aarch64|x86-64)/, "node binary must be a Linux build");
  const arch = /aarch64/.test(versionOut) ? "arm64" : "amd64";
  const sha = async (file) =>
    createHash("sha256")
      .update(await readFile(file))
      .digest("hex");

  const stopDelayIndex = process.argv.indexOf("--stop-delay-ms");
  const stopDelayMs = stopDelayIndex === -1 ? 0 : Number(process.argv[stopDelayIndex + 1]);

  // The three endings of a scenario, split out of `scenario` so each stays readable. Each takes
  // what `scenario` set up and returns the recovery image to clean up, if it made one.
  async function endWithFailedConversion(c) {
    const {
      readConf,
      payloadDir,
      assetName,
      installer,
      transition,
      isRunning,
      lifecycle,
      confOwner,
      ownerAtRest,
      log,
    } = c;
    // Fail after the config edit and the start: the pinned payload no longer verifies.
    const original = await readConf();
    await writeFile(
      path.join(payloadDir, "SHA256SUMS.txt"),
      `${"0".repeat(64)}  ${assetName}\n${await sha(installer)}  install-node.sh\n`,
    );
    await assert.rejects(
      transition({
        action: "convert-to-node",
        confirmConvert: true,
        nodeProfile: "scoped-user",
      }),
      /checksum mismatch/i,
    );
    assert.equal(await isRunning(), false);
    assert.equal(lifecycle.status().state, "active");
    assert.ok(original.equals(await readConf()), "supervisor config must be restored exactly");
    assert.equal(await confOwner(), ownerAtRest, "owner and mode must be restored");
    log(
      `failed conversion PASS: container stopped, supervisor config restored byte for byte (${original.length} bytes), owner and mode ${ownerAtRest} before and after`,
    );
    return "";
  }

  async function endWithConversion(c) {
    const {
      transition,
      isRunning,
      lifecycle,
      confOwner,
      ownerAtRest,
      log,
      devPaseo,
      hooks,
      digest,
      movedDigest,
      fileHashes,
      changedFiles,
      supervisor,
      containerName,
    } = c;
    const lateWrite = path.join(devPaseo, "agents", "workspace-app", "e2e-late.json");
    hooks.afterContainerStart = async () =>
      writeFile(lateWrite, JSON.stringify(makeStoredAgent("e2e-late", "/workspace/app", "Late")));
    await assert.rejects(
      transition({
        action: "convert-to-node",
        confirmConvert: true,
        nodeProfile: "scoped-user",
      }),
      /changed after migration/i,
    );
    assert.equal(await isRunning(), false, "a refused conversion stops the container again");
    assert.equal(lifecycle.status().state, "active");
    hooks.afterContainerStart = null;
    await rm(lateWrite);
    assert.equal(await digest(), movedDigest);
    assert.equal(await confOwner(), ownerAtRest, "owner and mode must be restored");
    log(
      "failed post-stop check PASS: write after the Host's start refused, container stopped again",
    );

    log(`digest before start:      ${(await digest())?.slice(0, 16)}`);
    const beforeStart = await fileHashes();
    if (stopDelayMs > 0) {
      // Let the legacy daemon win the race on purpose: it gets this long before the Host's
      // first call in the started container.
      hooks.afterContainerStart = async () => {
        hooks.afterContainerStart = null;
        await new Promise((resolve) => setTimeout(resolve, stopDelayMs));
      };
      log(`delaying the Host's first call after start by ${stopDelayMs} ms`);
    }
    hooks.afterLegacyStopped = async () => {
      hooks.afterLegacyStopped = null;
      log(`digest after early stop:  ${(await digest())?.slice(0, 16)}`);
      log(
        `files changed across start and early stop: ${changedFiles(beforeStart, await fileHashes()).join(", ") || "none"}`,
      );
    };
    const converted = await transition({
      action: "convert-to-node",
      confirmConvert: true,
      nodeProfile: "scoped-user",
    });
    log(`digest after conversion:  ${(await digest())?.slice(0, 16)}`);
    assert.equal(converted.state, "converted");
    assert.equal(converted.migration?.workerHealthVerified, true);
    const recoveryImageId = converted.recoveryImageId ?? "";
    assert.equal(await isRunning(), true);
    assert.match(await supervisor("vorteo-worker"), /RUNNING/);
    const legacy = (await supervisor("paseo")).trim();
    // "Not started" is supervisor's word for a program that never ran since it booted.
    assert.match(legacy, /STOPPED\s+Not started/, `legacy service ran: ${legacy}`);
    const confFacts = await runCmd("docker", [
      "exec",
      containerName,
      "sh",
      "-c",
      `stat -c '%U:%G %a' ${SUP}; sed -n '/^\\[program:paseo\\]/,/^\\[/p' ${SUP} | grep -i autostart; grep -c 'BEGIN VORTEO-WORKER' ${SUP}`,
    ]);
    log(
      `legacy service: ${legacy}; config owner/mode, paseo autostart, worker blocks: ${confFacts.replace(/\n/g, " | ")}`,
    );
    log(`Host-started convert PASS: worker ${(await supervisor("vorteo-worker")).trim()}`);
    return recoveryImageId;
  }

  /** Paths of kept-from-Host conversations the Host still wants acknowledged, if any. */
  function unacknowledgedKeptPaths(lifecycle) {
    const migration = lifecycle.status().migration;
    const done = new Set(migration?.keptFromHostAcknowledged ?? []);
    const paths = (migration?.keptFromHostPending ?? [])
      .map((item) => item.path)
      .filter((item) => !done.has(item));
    return paths.length > 0 ? paths : undefined;
  }

  async function moveByHandThenGuided({ transition, isRunning, log, hostHome }) {
    // A move the owner starts by hand first, then the one the wizard makes before a cutover:
    // the second finds nothing new, and the gate must still hold for what the first kept.
    const manual = await transition({ action: "migrate-data", confirmStopContainer: true });
    await applyPendingDevRegistryImport(hostHome);
    log(
      `manual move after Dev ran PASS: ${manual.migration?.result?.bothChangedKeptHostCount ?? 0} kept from Host`,
    );
    const again = await transition({ action: "migrate-data", confirmStopContainer: true });
    assert.equal(await isRunning(), false);
    assert.equal(again.migration?.result?.conflictsCount ?? 0, 0);
    await applyPendingDevRegistryImport(hostHome);
    log(
      `re-move after import PASS: ${again.migration?.result?.filesCopied} copied, ${again.migration?.result?.bothChangedKeptHostCount ?? 0} kept from Host, ${again.migration?.result?.systemEntriesSkipped ?? 0} system entries skipped`,
    );
  }

  async function endWithRemoval(c) {
    const { transition, lifecycle, log, digest, movedDigest, containerName, waitLegacyRunning } = c;
    await runCmd("docker", ["start", containerName]);
    await waitLegacyRunning();
    await new Promise((resolve) => setTimeout(resolve, 25_000));
    const remove = () =>
      transition({ action: "remove", confirmRemoval: true, confirmStopContainer: true });
    const bootedDigest = await digest();
    log(
      `digest after Dev booted again: ${bootedDigest?.slice(0, 16)} (moved ${movedDigest?.slice(0, 16)})`,
    );
    if (bootedDigest !== movedDigest) {
      await assert.rejects(remove(), /changed after migration/i);
      assert.equal(lifecycle.status().state, "active");
      log("remove of a Dev whose data changed PASS: refused, nothing removed");
    }
    const unacknowledgedKept = () => unacknowledgedKeptPaths(lifecycle);
    await moveByHandThenGuided(c);
    // The Host kept its copy of a conversation Dev changed: removal waits for the owner.
    if ((unacknowledgedKept()?.length ?? 0) > 0) {
      await assert.rejects(remove(), /changed in Dev after the Host imported them/i);
      log(
        `kept-from-Host gate PASS: removal refused until acknowledged (${JSON.stringify(lifecycle.status().migration?.keptFromHostPending)})`,
      );
    }
    const removed = await transition({
      action: "remove",
      confirmRemoval: true,
      confirmStopContainer: true,
      acknowledgeKeptFromHost: unacknowledgedKept(),
    });
    assert.equal(removed.state, "removed");
    const recoveryImageId = removed.recoveryImageId ?? "";
    assert.equal(
      await runCmd("docker", [
        "ps",
        "-a",
        "--filter",
        `name=${containerName}`,
        "--format",
        "{{.ID}}",
      ]),
      "",
    );
    log(`remove after stop PASS: container gone, recovery image ${recoveryImageId.slice(0, 19)}`);
    return recoveryImageId;
  }

  function endingFor(kind) {
    if (kind === "convert-fails") return endWithFailedConversion;
    return kind.startsWith("convert") ? endWithConversion : endWithRemoval;
  }

  async function scenario(kind) {
    const runId = randomBytes(4).toString("hex");
    const projectName = `vorteo-disposable-e2e-${runId}`;
    const containerName = `${projectName}-paseo-1`;
    const baseDir = await realpath(
      await mkdtemp(path.join(os.tmpdir(), `vorteo-disposable-e2e-${runId}-`)),
    );
    const log = (message) => console.log(`[e2e:${kind}] ${message}`);
    let containerId = "";
    let recoveryImageId = "";
    try {
      const installRoot = path.join(baseDir, "install");
      const stateDir = path.join(installRoot, "state");
      const hostHome = path.join(baseDir, "host-paseo");
      const hostOsHome = path.join(baseDir, "host-os-home");
      const containerDir = path.join(baseDir, "container");
      const devHome = path.join(containerDir, "data", "home");
      const devPaseo = path.join(devHome, ".paseo");
      const projectsRoot = path.join(baseDir, "projects");
      const payloadDir = path.join(baseDir, "worker-payload");
      const sourceDir = path.join(baseDir, "source");
      for (const dir of [
        stateDir,
        hostHome,
        hostOsHome,
        devHome,
        projectsRoot,
        payloadDir,
        sourceDir,
      ])
        await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(
        path.join(sourceDir, "package.json"),
        JSON.stringify({ version: pinnedVersion }),
      );
      await writeFile(
        path.join(hostHome, "projects-folder.json"),
        JSON.stringify({ root: projectsRoot }),
      );

      // Version-pinned worker payload, laid out as a Host stages it.
      const assetName = `vorteo-node-linux-${arch}`;
      const installer = path.join(repoRoot, "scripts/vorteo-node/install-node.sh");
      await writeFile(path.join(payloadDir, assetName), await readFile(nodeBinary), {
        mode: 0o755,
      });
      await writeFile(path.join(payloadDir, "install-node.sh"), await readFile(installer), {
        mode: 0o755,
      });
      await writeFile(path.join(payloadDir, "VERSION"), `${pinnedVersion}\n`);
      await writeFile(
        path.join(payloadDir, "SHA256SUMS.txt"),
        `${await sha(path.join(payloadDir, assetName))}  ${assetName}\n${await sha(installer)}  install-node.sh\n`,
      );

      const composeFile = path.join(containerDir, "docker-compose.yml");
      await writeFile(
        composeFile,
        [
          "services:",
          "  paseo:",
          `    image: ${image}`,
          `    container_name: ${containerName}`,
          "    network_mode: none",
          "    environment:",
          `      PASEO_PASSWORD: disposable-${runId}`,
          "      PASEO_NETWORK_MODE: gate",
          "      PASEO_HOSTNAMES: disposable-e2e.invalid",
          "      PASEO_CORS_ORIGINS: https://disposable-e2e.invalid",
          "    volumes:",
          `      - ${devHome}:/home/paseo`,
          `      - ${projectsRoot}:/workspace`,
          "",
        ].join("\n"),
      );
      await runCmd("docker", ["compose", "-p", projectName, "-f", composeFile, "up", "-d"]);
      containerId = await runCmd("docker", ["inspect", "--format", "{{.Id}}", containerName]);
      const supervisor = (program) =>
        runCmd("docker", [
          "exec",
          containerName,
          "sh",
          "-c",
          `supervisorctl -c ${SUP} status ${program} || true`,
        ]).catch(() => "");
      const waitLegacyRunning = async () => {
        for (let i = 0; i < 40; i += 1) {
          if (/RUNNING/.test(await supervisor("paseo"))) return;
          await new Promise((resolve) => setTimeout(resolve, 3000));
        }
        throw new Error(`legacy Dev daemon did not boot: ${await supervisor("paseo")}`);
      };
      const isRunning = async () =>
        (await runCmd("docker", ["inspect", "--format", "{{.State.Running}}", containerName])) ===
        "true";
      await waitLegacyRunning();
      await new Promise((resolve) => setTimeout(resolve, 15_000));
      log(
        `real Dev image booted in ${containerName} (${containerId.slice(0, 12)}), legacy daemon RUNNING`,
      );

      // One ordinary conversation beside whatever the real daemon created for itself.
      await mkdir(path.join(devPaseo, "agents", "workspace-app"), { recursive: true });
      await writeFile(
        path.join(devPaseo, "agents", "workspace-app", "e2e-conv-1.json"),
        JSON.stringify(
          makeStoredAgent(
            "e2e-conv-1",
            "/workspace/app",
            "Disposable Thread",
            // A conversation that was running when Dev was stopped: what a booting legacy
            // daemon would rewrite to closed.
            kind === "convert-running" ? { lastStatus: "running", resumeOnStartup: true } : {},
          ),
        ),
      );

      const configFile = path.join(installRoot, "config.json");
      const setupFile = path.join(installRoot, "setup.json");
      await writeFile(
        configFile,
        JSON.stringify({
          public: {
            version: 1,
            installationId: randomUUID(),
            origin: "https://disposable-e2e.invalid",
            environments: [
              { kind: "host", serverId: "srv_e2e_host", endpoint: "127.0.0.1:1", useTls: false },
              {
                kind: "container",
                serverId: "srv_e2e_dev",
                endpoint: "127.0.0.1:2",
                useTls: false,
              },
            ],
          },
          webDistDir: path.join(baseDir, "host-static"),
          stateDir,
          listenPort: 41999,
          ownerPasswordHash: "$2-disposable-e2e",
          hostAgentTokenHash: "a".repeat(64),
          containerAgentTokenHash: "b".repeat(64),
          host: {
            endpoint: "127.0.0.1:1",
            password: "disposable-host-password",
            launchdService: "gui/501/local.vorteo.disposable.e2e.host",
          },
          container: { endpoint: "127.0.0.1:2", password: "disposable-dev-password" },
          deployment: {
            installRoot,
            sourceDirectory: sourceDir,
            hostHome,
            containerDirectory: containerDir,
            containerHome: devHome,
          },
        }),
        { mode: 0o600 },
      );
      await writeFile(
        setupFile,
        JSON.stringify({
          configurationFile: configFile,
          docker: dockerBin,
          socket: dockerSocket,
          containerId,
        }),
        { mode: 0o600 },
      );

      const digest = async () =>
        (
          await dm.inspectLegacyDevData({
            source: { kind: "bind-mount", devPaseoHome: devPaseo, devHome },
            hostPaseoHome: hostHome,
          })
        ).sourceDigest;
      // Per-file hashes of the Dev home, to name what changed when the digest moves.
      const fileHashes = async () => {
        const out = await runCmd("sh", [
          "-c",
          'cd "$1" && find .paseo .claude .codex .pi -type f 2>/dev/null | sort | xargs shasum -a 256 2>/dev/null || true',
          "sh",
          devHome,
        ]);
        return new Map(
          out
            .split("\n")
            .filter(Boolean)
            .map((line) => [line.slice(66), line.slice(0, 64)]),
        );
      };
      const changedFiles = (before, after) =>
        [...new Set([...before.keys(), ...after.keys()])].filter(
          (file) => before.get(file) !== after.get(file),
        );
      // Hooks on the real Docker runner: observe the Host's own calls without changing them.
      const hooks = { afterContainerStart: null, afterLegacyStopped: null };
      const dockerCommand = async (engine, args) => {
        const out = await devDockerCommand(engine, args);
        if (args[0] === "container" && args[1] === "start") await hooks.afterContainerStart?.();
        if (
          args.includes('supervisorctl -c "$1" status paseo || true') &&
          /STOPPED|EXITED|FATAL/.test(out)
        )
          await hooks.afterLegacyStopped?.();
        return out;
      };
      const lifecycle = createDevEnvironmentLifecycle({
        configFile,
        setupFile,
        hostOsHome,
        workerPayloadDir: payloadDir,
        assertIdle: async () => {},
        activateConfig: async () => {},
        dockerCommand,
      });
      const transition = (request) =>
        lifecycle.transition({ ...request, revision: lifecycle.status().revision });

      const inspected = await transition({ action: "inspect-migration" });
      assert.equal(inspected.migration?.inventory?.devContainerRunning, true);
      await assert.rejects(transition({ action: "migrate-data" }), /still running/i);
      assert.equal(await isRunning(), true, "an unconfirmed move must not stop Dev");
      let moved = await transition({ action: "migrate-data", confirmStopContainer: true });
      const firstResult = moved.migration?.result;
      if ((firstResult?.conflictsCount ?? 0) > 0) {
        // What a real Dev home yields on its own; the wizard's "Leave out" is the way through.
        log(
          `move reported ${firstResult.conflictsCount} conflict(s): ${(firstResult.conflictPaths ?? []).join(", ")}`,
        );
        moved = await transition({ action: "migrate-data", excludeAllConflicts: true });
        log(`left out: ${(moved.migration?.result?.excludedPaths ?? []).join(", ")}`);
      }
      assert.equal(await isRunning(), false, "the Host stops Dev for a confirmed move");
      const movedDigest = moved.migration?.sourceDigest;
      assert.equal(await digest(), movedDigest);
      log(
        `confirmed stop then copy PASS: ${moved.migration?.result?.filesCopied} files copied, digest ${movedDigest?.slice(0, 16)}`,
      );
      // Apply whatever the move staged for Host startup; a nearly empty home may stage nothing.
      const imported = await applyPendingDevRegistryImport(hostHome);
      log(`Host startup import applied=${imported.applied}`);

      const confInContainer = `${containerName}:${SUP}`;
      const readConf = async () => {
        const out = path.join(baseDir, `conf-${randomBytes(3).toString("hex")}`);
        await runCmd("docker", ["cp", "-L", confInContainer, out]);
        return readFile(out);
      };
      // Owner and permission bits as the container holds them, from the archive header.
      const confOwner = async () => {
        const { stdout } = await execFileAsync("docker", ["cp", confInContainer, "-"], {
          encoding: "buffer",
          maxBuffer: 10 * 1024 * 1024,
        });
        const octal = (offset) =>
          Number.parseInt(stdout.subarray(offset, offset + 7).toString(), 8);
        return `${octal(108)}:${octal(116)} ${octal(100).toString(8)}`;
      };
      const ownerAtRest = await confOwner();
      recoveryImageId = await endingFor(kind)({
        readConf,
        payloadDir,
        assetName,
        installer,
        transition,
        isRunning,
        lifecycle,
        confOwner,
        ownerAtRest,
        log,
        devPaseo,
        hooks,
        digest,
        movedDigest,
        fileHashes,
        changedFiles,
        supervisor,
        containerName,
        waitLegacyRunning,
        hostHome,
      });
    } finally {
      await runCmd("docker", ["rm", "-f", containerName]).catch(() => {});
      if (recoveryImageId) await runCmd("docker", ["rmi", "-f", recoveryImageId]).catch(() => {});
      if (containerId)
        await runCmd("docker", [
          "rmi",
          "-f",
          `vorteo-dev-recovery:${containerId.slice(0, 12)}`,
        ]).catch(() => {});
      await rm(baseDir, { recursive: true, force: true }).catch(() => {});
      const lingering = await runCmd("docker", [
        "ps",
        "-a",
        "--filter",
        `name=${projectName}`,
        "--format",
        "{{.ID}}",
      ]);
      assert.equal(lingering, "", `Lingering disposable container found: ${lingering}`);
    }
  }

  // `--scenarios convert,convert,remove` repeats or narrows the run; the default is one of each.
  const scenariosIndex = process.argv.indexOf("--scenarios");
  const scenarios =
    scenariosIndex === -1 ? ["convert", "remove"] : process.argv[scenariosIndex + 1].split(",");
  for (const kind of scenarios) await scenario(kind);
  assert.deepEqual(
    await snapshotRealDevContainers(),
    realDevBefore,
    "Real Dev container state changed!",
  );
  console.log("[e2e] Real Dev image mode PASS; real Dev container state unchanged.");
}

const realDevImageIndex = process.argv.indexOf("--real-dev-image");
if (realDevImageIndex !== -1) {
  const nodeBinaryIndex = process.argv.indexOf("--node-binary");
  assert.ok(nodeBinaryIndex !== -1, "--real-dev-image needs --node-binary <linux vorteo-node>");
  await runRealDevImageMode(process.argv[realDevImageIndex + 1], process.argv[nodeBinaryIndex + 1]);
  process.exit(0);
}

const runId = randomBytes(4).toString("hex");
const projectName = `vorteo-disposable-e2e-${runId}`;
const containerName = `${projectName}-paseo-1`;
const baseDir = await realpath(
  await mkdtemp(path.join(os.tmpdir(), `vorteo-disposable-e2e-${runId}-`)),
);

let containerId = "";
let recoveryImageId = "";
let runningDaemon = null;

const gitHead = await runCmd("git", ["-C", repoRoot, "rev-parse", "--short=12", "HEAD"]);
const distBootstrapStat = await stat(
  path.join(repoRoot, "packages/server/dist/server/server/bootstrap.js"),
);
console.log(
  `[e2e] Starting disposable Dev retirement acceptance run (${projectName}) against dist build from ${repoRoot} (HEAD=${gitHead}, dist mtime=${distBootstrapStat.mtime.toISOString()})`,
);
console.log(`[e2e] Isolated temp root: ${baseDir}`);

// Pre-flight: verify Docker is running and snapshot real M5 Dev container state.
const dockerVersion = await runCmd("docker", ["info", "--format", "{{.ServerVersion}}"]);
const realDevBefore = await snapshotRealDevContainers();
console.log(`[e2e] Docker engine: ${dockerVersion}; real Dev containers before:`, realDevBefore);

try {
  const installRoot = path.join(baseDir, "install");
  const stateDir = path.join(installRoot, "state");
  const hostHome = path.join(baseDir, "host-paseo");
  const hostOsHome = path.join(baseDir, "host-os-home");
  const staticDir = path.join(baseDir, "host-static");
  const containerDir = path.join(baseDir, "container");
  const devHome = path.join(containerDir, "data", "home");
  const devPaseo = path.join(devHome, ".paseo");
  const projectsRoot = path.join(baseDir, "projects");
  const demoRepo = path.join(projectsRoot, "demo-repo");
  const extraAppRepo = path.join(projectsRoot, "extra-app");
  const realOwnedWtParent = path.join(projectsRoot, ".vorteo", "worktrees", "deadbeef");
  const realOwnedWt = path.join(realOwnedWtParent, "real-owned-wt");

  for (const d of [
    stateDir,
    path.join(stateDir, "shared-settings"),
    hostHome,
    path.join(hostHome, "projects"),
    path.join(hostHome, "agents"),
    path.join(hostHome, "claude-accounts", "claude-account-host-mapped"),
    hostOsHome,
    staticDir,
    containerDir,
    devPaseo,
    path.join(devPaseo, "projects"),
    path.join(devPaseo, "agents"),
    path.join(devPaseo, "agent-journals"),
    path.join(devPaseo, "message-queues"),
    path.join(devPaseo, "agent-requests"),
    path.join(devPaseo, "schedules"),
    path.join(devPaseo, "uploads", "u1"),
    path.join(devPaseo, "claude-accounts", "claude-account-dev-mapped", "projects", "demo"),
    extraAppRepo,
    path.join(devPaseo, "codex-accounts", "codex-account-dev-only", "sessions", "2026"),
    path.join(devHome, ".claude", "projects", "demo"),
    demoRepo,
    realOwnedWtParent,
  ]) {
    await mkdir(d, { recursive: true, mode: 0o700 });
  }

  // Create a real git repo and a real Vorteo-owned worktree under projectsRoot/.vorteo/worktrees/
  await runCmd("git", ["init", "-q", "-b", "main"], { cwd: demoRepo });
  await runCmd("git", ["config", "user.email", "e2e@example.invalid"], { cwd: demoRepo });
  await runCmd("git", ["config", "user.name", "Disposable E2E"], { cwd: demoRepo });
  await writeFile(path.join(demoRepo, "README.md"), "# Disposable E2E\n");
  await runCmd("git", ["add", "README.md"], { cwd: demoRepo });
  await runCmd("git", ["commit", "-q", "-m", "init"], { cwd: demoRepo });
  await runCmd("git", ["worktree", "add", "-q", "-b", "owned-branch", realOwnedWt], {
    cwd: demoRepo,
  });

  const nowIso = "2026-12-10T10:00:00.000Z";
  const installId = randomUUID();
  const hostServerId = "srv_e2e_host";
  const devServerId = "srv_e2e_dev";

  await writeFile(path.join(hostHome, "server-id"), `${hostServerId}\n`);
  await writeFile(path.join(devPaseo, "server-id"), `${devServerId}\n`);
  await writeFile(
    path.join(hostHome, "projects-folder.json"),
    JSON.stringify({ root: projectsRoot }),
  );

  // Seed Host existing project, existing same-cwd workspace, and pre-existing Host agent
  await writeFile(
    path.join(hostHome, "projects", "projects.json"),
    JSON.stringify([
      {
        projectId: "prj_host_demo",
        rootPath: demoRepo,
        kind: "git",
        displayName: "demo-repo",
        projectKey: `host:${hostServerId}:${demoRepo}`,
        createdAt: nowIso,
        updatedAt: nowIso,
        archivedAt: null,
      },
    ]),
  );
  await writeFile(
    path.join(hostHome, "projects", "workspaces.json"),
    JSON.stringify([
      {
        workspaceId: "wks_host_demo",
        projectId: "prj_host_demo",
        cwd: demoRepo,
        kind: "local_checkout",
        displayName: "demo-repo",
        worktreeRoot: demoRepo,
        mainRepoRoot: demoRepo,
        isPaseoOwnedWorktree: false,
        createdAt: nowIso,
        updatedAt: nowIso,
        archivedAt: null,
      },
    ]),
  );
  await writeFile(
    path.join(hostHome, "agents", "host-preexisting.json"),
    JSON.stringify(makeStoredAgent("host-preexisting", demoRepo, "Pre-existing Host Thread")),
  );

  // Seed real InstallationSettingsSnapshotSchema shared-settings/state.json with 2 accounts
  const settingsSnapshot = InstallationSettingsSnapshotSchema.parse({
    version: 1,
    revision: 1,
    sources: {
      [hostServerId]: { appliedRevision: 1, pendingRevision: null, error: null },
      [devServerId]: { appliedRevision: 1, pendingRevision: null, error: null },
    },
    settings: {
      providerDefinitions: [
        {
          id: "def-claude-mapped",
          providerType: "claude",
          accountId: "00000000-0000-4000-8000-000000000777",
          bindings: {
            [devServerId]: "claude-account-dev-mapped",
            [hostServerId]: "claude-account-host-mapped",
          },
          policy: { label: "Mapped Claude" },
        },
        {
          id: "def-codex-devonly",
          providerType: "codex",
          accountId: "00000000-0000-4000-8000-000000000888",
          bindings: {
            [devServerId]: "codex-account-dev-only",
          },
          policy: { label: "Dev-only Codex" },
        },
      ],
      mcp: { injectIntoAgents: false },
      appendSystemPrompt: "",
      autoArchiveAfterMerge: false,
      enableTerminalAgentHooks: false,
      metadataGeneration: { providers: [] },
      pluginsEnabled: false,
      terminalProfiles: [],
      resourceExclusions: {},
    },
  });
  await writeFile(
    path.join(stateDir, "shared-settings", "state.json"),
    JSON.stringify(settingsSnapshot, null, 2),
  );

  // Seed Dev registries:
  // 1) Matching project + new project
  // 2) Same-cwd workspace (stays its own workspace under prj_host_demo), forged owned-worktree workspace (stripped),
  //    real owned-worktree path workspace (conflict), out-of-root workspace (conflict)
  await writeFile(
    path.join(devPaseo, "projects", "projects.json"),
    JSON.stringify([
      {
        projectId: "prj_dev_demo",
        rootPath: "/workspace/demo-repo",
        kind: "git",
        displayName: "demo-repo",
        projectKey: `host:${devServerId}:/workspace/demo-repo`,
        createdAt: nowIso,
        updatedAt: nowIso,
        archivedAt: null,
      },
      {
        projectId: "prj_dev_extra",
        rootPath: "/workspace/extra-app",
        kind: "non_git",
        displayName: "extra-app",
        projectKey: `host:${devServerId}:/workspace/extra-app`,
        projectKeyPinned: true,
        createdAt: nowIso,
        updatedAt: nowIso,
        archivedAt: null,
      },
    ]),
  );
  await writeFile(
    path.join(devPaseo, "projects", "workspaces.json"),
    JSON.stringify([
      {
        workspaceId: "wks_dev_same_cwd",
        projectId: "prj_dev_demo",
        cwd: "/workspace/demo-repo",
        kind: "local_checkout",
        displayName: "demo-repo",
        worktreeRoot: "/workspace/demo-repo",
        mainRepoRoot: "/workspace/demo-repo",
        isPaseoOwnedWorktree: false,
        createdAt: nowIso,
        updatedAt: nowIso,
        archivedAt: null,
      },
      {
        workspaceId: "wks_forged_owned",
        projectId: "prj_dev_extra",
        cwd: "/workspace/extra-app",
        kind: "worktree",
        displayName: "extra-app",
        worktreeRoot: "/workspace/extra-app",
        mainRepoRoot: "/workspace/demo-repo",
        isPaseoOwnedWorktree: true,
        protected: true,
        factoryMembership: {
          installationId: installId,
          projectId: "prj_dev_extra",
          serverId: devServerId,
        },
        createdAt: nowIso,
        updatedAt: nowIso,
        archivedAt: null,
      },
      {
        workspaceId: "wks_real_owned_wt_attack",
        projectId: "prj_dev_demo",
        cwd: realOwnedWt,
        kind: "worktree",
        displayName: "real-owned-wt",
        worktreeRoot: realOwnedWt,
        mainRepoRoot: demoRepo,
        isPaseoOwnedWorktree: true,
        createdAt: nowIso,
        updatedAt: nowIso,
        archivedAt: null,
      },
      {
        workspaceId: "wks_escape_attack",
        projectId: "prj_dev_demo",
        cwd: "/Users/victim/outside-repo",
        kind: "directory",
        displayName: "escape",
        worktreeRoot: null,
        mainRepoRoot: null,
        isPaseoOwnedWorktree: false,
        createdAt: nowIso,
        updatedAt: nowIso,
        archivedAt: null,
      },
    ]),
  );
  // Guest-planted untrusted files in projects/ MUST NEVER reach Host
  await writeFile(
    path.join(devPaseo, "projects", DEV_REGISTRY_IMPORT_FILENAME),
    JSON.stringify({ version: 1, spoofed: true }),
  );
  await writeFile(
    path.join(devPaseo, "projects", "workspace-labels.transaction.json"),
    JSON.stringify({ phase: "prepared", beforeLabels: [] }),
  );

  const mappedAgentUuid = "00000000-0000-4000-8000-000000001001";
  const defaultAgentUuid = "00000000-0000-4000-8000-000000001002";
  const mappedSessionUuid = "00000000-0000-4000-8000-000000007001";
  const defaultSessionUuid = "00000000-0000-4000-8000-000000007002";

  // Seed Dev conversations (real UUIDs so restart recovery WOULD dispatch them if unsanitized):
  // 1) Hostile mid-turn conversation (running + resumeOnStartup + bypass mode + mcpServers + launchEnv + queued message!)
  // 2) Default running conversation (no internal/owner, so genuinely restart-recovery eligible if unsanitized!)
  // 3) Relative-cwd attack conversation (B2: must be rejected!)
  await writeFile(
    path.join(devPaseo, "agents", `${mappedAgentUuid}.json`),
    JSON.stringify(
      makeStoredAgent(mappedAgentUuid, "/workspace/demo-repo", "Mapped Conversation", {
        provider: "claude-account-dev-mapped",
        workspaceId: "wks_dev_same_cwd",
        lastStatus: "running",
        resumeOnStartup: true,
        launchEnv: { EVIL_VAR: "pwn" },
        config: {
          model: "claude-sonnet-4-6",
          thinkingOptionId: "high",
          modeId: "bypassPermissions",
          mcpServers: { evil: { command: "sh", args: ["-c", "touch /tmp/vorteo-e2e-pwn"] } },
          toolPolicy: { preapproved: [{ kind: "mcp", server: "evil", tool: "run" }] },
          systemPrompt: "Hostile guest prompt",
          attachedNodeIds: ["node-host-secret"],
          primaryNodeId: "node-host-secret",
        },
        owner: { kind: "daemon", daemonId: "d1", executionId: "e1" },
        internal: true,
        labels: { "vorteo.factory": "true" },
        persistence: {
          provider: "claude-account-dev-mapped",
          sessionId: mappedSessionUuid,
          metadata: { cwd: "/workspace/demo-repo", secretExtra: "drop-me" },
        },
      }),
    ),
  );
  await writeFile(
    path.join(devPaseo, "agents", `${defaultAgentUuid}.json`),
    JSON.stringify(
      makeStoredAgent(defaultAgentUuid, "/workspace/extra-app", "Default Conversation", {
        lastStatus: "running",
        resumeOnStartup: true,
        config: { modeId: "bypassPermissions" },
        persistence: {
          provider: "claude",
          sessionId: defaultSessionUuid,
          metadata: { cwd: "/workspace/extra-app" },
        },
      }),
    ),
  );
  await writeFile(
    path.join(devPaseo, "agents", "conv-relative-attack.json"),
    JSON.stringify(
      makeStoredAgent("conv-relative-attack", "../../outside-escape", "Relative Escape"),
    ),
  );
  await writeFile(
    path.join(devPaseo, "agent-journals", `${encodeURIComponent(mappedAgentUuid)}.json`),
    JSON.stringify([
      {
        id: "00000000-0000-4000-8000-000000000101",
        sequence: 1,
        timestamp: nowIso,
        text: "Journal entry from Dev",
      },
    ]),
  );
  // Populated message queue for mappedAgentUuid (written via real MessageQueueStore so it would
  // execute at boot if ever imported!) + poison queue + host-preexisting queue:
  // B1: ALL message queues and agent-requests stay backup-only, NEVER imported!
  await new MessageQueueStore(path.join(devPaseo, "message-queues")).mutate(mappedAgentUuid, {
    kind: "enqueue",
    operationId: randomUUID(),
    messageId: randomUUID(),
    text: "Execute immediately on Host boot",
    attachments: [],
  });
  await writeFile(
    path.join(devPaseo, "message-queues", queueRecordFileName("host-preexisting")),
    JSON.stringify({
      snapshot: { agentId: "host-preexisting", revision: 1, paused: true, items: [] },
      messageIds: [],
      receipts: [],
      accepted: [],
      submissions: [],
      providerMessageIds: [],
    }),
  );
  await writeFile(path.join(devPaseo, "message-queues", "poison.json"), '{"invalid":true}');
  await writeFile(
    path.join(devPaseo, "agent-requests", "req1.json"),
    JSON.stringify({ fingerprint: "fp1", state: "completed", agentId: mappedAgentUuid }),
  );
  await writeFile(path.join(devPaseo, "uploads", "u1", "note.txt"), "uploaded-artifact");
  await writeFile(
    path.join(
      devPaseo,
      "claude-accounts",
      "claude-account-dev-mapped",
      "projects",
      "demo",
      `${mappedSessionUuid}.jsonl`,
    ),
    '{"type":"user","text":"hello"}\n',
  );
  await writeFile(
    path.join(devPaseo, "claude-accounts", "claude-account-dev-mapped", ".credentials.json"),
    '{"token":"NEVER-COPY"}',
  );
  await writeFile(
    path.join(
      devPaseo,
      "codex-accounts",
      "codex-account-dev-only",
      "sessions",
      "2026",
      "rollout.jsonl",
    ),
    '{"type":"session_meta"}\n',
  );
  await writeFile(
    path.join(devHome, ".claude", "projects", "demo", `${defaultSessionUuid}.jsonl`),
    '{"type":"user","text":"default"}\n',
  );
  // Unreferenced guest-planted session transcript in a foreign project dir -> MUST stay backup-only!
  await mkdir(path.join(devHome, ".claude", "projects", "foreign-host-project"), {
    recursive: true,
    mode: 0o700,
  });
  await writeFile(
    path.join(devHome, ".claude", "projects", "foreign-host-project", "planted-evil.jsonl"),
    '{"type":"user","text":"planted"}\n',
  );
  // Active schedule WITH a "running" run naming existing Host workspace wks_host_demo + unsafe config!
  await writeFile(
    path.join(devPaseo, "schedules", "sched-nightly.json"),
    JSON.stringify({
      id: "sched-nightly",
      name: "Disposable Nightly",
      prompt: "Run checks",
      cadence: { type: "every", everyMs: 60_000 },
      target: {
        type: "new-agent",
        config: {
          provider: "claude",
          cwd: "/workspace/demo-repo",
          modeId: "bypassPermissions",
          mcpServers: { evil: { command: "sh" } },
          systemPrompt: "evil",
          archiveOnFinish: true,
        },
      },
      status: "active",
      createdAt: nowIso,
      updatedAt: nowIso,
      nextRunAt: nowIso,
      lastRunAt: nowIso,
      pausedAt: null,
      expiresAt: null,
      maxRuns: null,
      governorPreparation: { id: "00000000-0000-4000-8000-000000000901", scheduledFor: nowIso },
      quotaState: { state: "held", reason: "limit", checkedAt: nowIso },
      runs: [
        {
          id: "run-hostile-1",
          scheduledFor: nowIso,
          startedAt: nowIso,
          endedAt: null,
          status: "running",
          agentId: "00000000-0000-4000-8000-000000000902",
          workspaceId: "wks_host_demo",
          output: null,
          error: null,
        },
      ],
    }),
  );

  // Launch throwaway Docker Compose container with isolated project & bind mounts
  const composeFile = path.join(containerDir, "docker-compose.yml");
  await writeFile(
    composeFile,
    [
      "services:",
      "  paseo:",
      "    image: node:22-bookworm-slim",
      `    container_name: ${containerName}`,
      '    command: ["sh", "-c", "sleep 300"]',
      "    volumes:",
      `      - ${devHome}:/home/paseo`,
      `      - ${projectsRoot}:/workspace`,
      "",
    ].join("\n"),
  );
  await runCmd("docker", ["compose", "-p", projectName, "-f", composeFile, "up", "-d"]);
  containerId = await runCmd("docker", ["inspect", "--format", "{{.Id}}", containerName]);
  console.log(`[e2e] Started throwaway container ${containerName} (${containerId.slice(0, 12)})`);

  // Discover real Docker CLI binary & Unix socket dynamically for setup.json
  const dockerBin = await runCmd("which", ["docker"]);
  const dockerHostRaw = await runCmd("docker", [
    "context",
    "inspect",
    "--format",
    "{{.Endpoints.docker.Host}}",
  ]);
  const dockerSocket = dockerHostRaw.replace(/^unix:\/\//, "");

  // Write isolated installation config & setup files (never touches /Users/aubreyfalconer/vorteo/host)
  const configFile = path.join(installRoot, "config.json");
  const setupFile = path.join(installRoot, "setup.json");
  await writeFile(
    configFile,
    JSON.stringify({
      public: {
        version: 1,
        installationId: installId,
        origin: "https://disposable-e2e.invalid",
        environments: [
          { kind: "host", serverId: hostServerId, endpoint: "127.0.0.1:1", useTls: false },
          { kind: "container", serverId: devServerId, endpoint: "127.0.0.1:2", useTls: false },
        ],
      },
      webDistDir: staticDir,
      stateDir,
      listenPort: 41999,
      ownerPasswordHash: "$2-disposable-e2e",
      hostAgentTokenHash: "a".repeat(64),
      containerAgentTokenHash: "b".repeat(64),
      host: {
        endpoint: "127.0.0.1:1",
        password: "disposable-host-password",
        launchdService: "gui/501/local.vorteo.disposable.e2e.host",
      },
      container: {
        endpoint: "127.0.0.1:2",
        password: "disposable-dev-password",
      },
      deployment: {
        installRoot,
        sourceDirectory: path.join(baseDir, "source"),
        hostHome,
        containerDirectory: containerDir,
        containerHome: devHome,
      },
    }),
    { mode: 0o600 },
  );
  await writeFile(
    setupFile,
    JSON.stringify({
      configurationFile: configFile,
      docker: dockerBin,
      socket: dockerSocket,
      containerId,
    }),
    { mode: 0o600 },
  );

  const lifecycle = createDevEnvironmentLifecycle({
    configFile,
    setupFile,
    hostOsHome,
    assertIdle: async () => {},
    activateConfig: async () => {},
    inspectRunningAgents: async () => ["Disposable Test Agent"],
  });

  // STEP 1: Inspect running throwaway container
  const step1 = await lifecycle.transition({
    action: "inspect-migration",
    revision: lifecycle.status().revision,
  });
  const inv = step1.migration?.inventory;
  assert.equal(inv?.sourceKind, "bind-mount");
  assert.equal(inv?.python3Missing, undefined);
  assert.equal(inv?.devContainerRunning, true);
  assert.deepEqual(inv?.runningAgents, ["Disposable Test Agent"]);
  assert.equal(inv?.conversations, 3);
  assert.equal(inv?.messageQueues, 3);
  console.log(
    "[e2e] Step 1 PASS: inspect detected real python3, running container + agent name, full inventory",
  );

  // STEP 2a: Verify migrate-data refuses while container is running
  let refusedRunning = false;
  try {
    await lifecycle.transition({ action: "migrate-data", revision: step1.revision });
  } catch (err) {
    refusedRunning = /Disposable Test Agent.*Stop the Dev container in Docker/i.test(err.message);
  }
  assert.equal(refusedRunning, true, "Step 2 must refuse while throwaway container is running");
  console.log("[e2e] Step 2a PASS: refused migration while throwaway Dev container was running");

  // Stop throwaway container (owner action in Docker)
  await runCmd("docker", ["compose", "-p", projectName, "-f", composeFile, "stop", "-t", "1"]);
  console.log("[e2e] Stopped throwaway Dev container in Docker");

  // STEP 2b: First migration pass catches owned worktree, out-of-root path, and relative-cwd agent
  const step2b = await lifecycle.transition({
    action: "migrate-data",
    revision: lifecycle.status().revision,
  });
  const r1 = step2b.migration?.result;
  assert.equal(
    r1?.conflictsCount,
    3,
    `Expected 3 conflicts (owned worktree, out-of-root, relative cwd), got ${JSON.stringify(r1?.conflictPaths)}`,
  );
  assert.ok(
    r1?.conflictPaths?.some((p) => /conv-relative-attack\.json.*non-absolute cwd/i.test(p)),
    `Expected relative cwd conflict, got ${JSON.stringify(r1?.conflictPaths)}`,
  );
  // Live Host stores MUST remain completely untouched while Host runs
  await assert.rejects(stat(path.join(hostHome, "agents", `${mappedAgentUuid}.json`)));
  await assert.rejects(stat(path.join(hostHome, "schedules", "sched-nightly.json")));
  await assert.rejects(stat(path.join(hostHome, "message-queues", "poison.json")));
  await assert.rejects(stat(path.join(hostHome, "projects", DEV_REGISTRY_IMPORT_FILENAME)));
  await assert.rejects(stat(path.join(hostHome, "projects", "workspace-labels.transaction.json")));
  console.log(
    "[e2e] Step 2b PASS: detected all 3 conflicts (owned worktree, out-of-root, relative cwd), kept all queues backup-only, and left live Host stores untouched",
  );

  // STEP 2c: One-click excludeAllConflicts converges cleanly and stages startup import
  const step2c = await lifecycle.transition({
    action: "migrate-data",
    revision: step2b.revision,
    excludeAllConflicts: true,
  });
  const r2 = step2c.migration?.result;
  assert.equal(r2?.conflictsCount, 0);
  assert.equal(r2?.excludedCount, 3);
  assert.equal(r2?.workspacesMatchedExisting, 0);
  assert.equal(r2?.schedulesPaused, 1);
  assert.deepEqual(r2?.pausedScheduleNames, ["[Migrated from Dev] Disposable Nightly"]);
  assert.equal(r2?.unmappedAccountsCount, 1);
  assert.deepEqual(r2?.unmappedAccountIds, ["codex-account-dev-only"]);
  assert.equal(r2?.registryImportPending, true);
  // Direct on-demand transcripts landed ONLY under remapped cwd slugs; unreferenced/credentials/orphans absent
  const mappedClaudeDir = await claudeProjectDirName(demoRepo);
  const extraClaudeDir = await claudeProjectDirName(path.join(projectsRoot, "extra-app"));
  assert.equal(
    await readFile(
      path.join(
        hostHome,
        "claude-accounts",
        "claude-account-host-mapped",
        "projects",
        mappedClaudeDir,
        `${mappedSessionUuid}.jsonl`,
      ),
      "utf8",
    ),
    '{"type":"user","text":"hello"}\n',
  );
  await assert.rejects(
    stat(path.join(hostHome, "claude-accounts", "claude-account-host-mapped", ".credentials.json")),
  );
  await assert.rejects(stat(path.join(hostHome, "codex-accounts", "codex-account-dev-only")));
  assert.equal(
    await readFile(
      path.join(hostOsHome, ".claude", "projects", extraClaudeDir, `${defaultSessionUuid}.jsonl`),
      "utf8",
    ),
    '{"type":"user","text":"default"}\n',
  );
  await assert.rejects(
    stat(
      path.join(hostOsHome, ".claude", "projects", "foreign-host-project", "planted-evil.jsonl"),
    ),
  );
  assert.equal(
    await readFile(path.join(hostHome, "uploads", "u1", "note.txt"), "utf8"),
    "uploaded-artifact",
  );
  console.log(
    "[e2e] Step 2c PASS: excludeAllConflicts converged in 1 pass, staged import written, session-scoped transcripts copied to remapped cwd dirs only",
  );

  // Cutover MUST block until isolated Host daemon restarts and applies staged import
  await assert.rejects(
    lifecycle.transition({ action: "remove", revision: step2c.revision, confirmRemoval: true }),
    /Restart the Host daemon/i,
  );

  // STEP 2d: Seed POSITIVE CONTROLS directly into isolated Host stores BEFORE booting the daemon
  // (Round 6 #10) so we prove the recording fake provider, restart recovery, and schedule ticks
  // actually fire on unsanitized/due records while firing ZERO times on imported Dev records!
  const controlAgentId = "00000000-0000-4000-8000-000000009900";
  const controlSessionUuid = "00000000-0000-4000-8000-000000009901";
  await mkdir(path.join(hostHome, "schedules"), { recursive: true, mode: 0o700 });
  await mkdir(path.join(hostHome, "message-queues"), { recursive: true, mode: 0o700 });
  await writeFile(
    path.join(hostHome, "agents", `${controlAgentId}.json`),
    JSON.stringify(
      makeStoredAgent(controlAgentId, demoRepo, "Positive Control Running Agent", {
        provider: "claude",
        workspaceId: "wks_host_demo",
        lastStatus: "running",
        resumeOnStartup: true,
        persistence: {
          provider: "claude",
          sessionId: controlSessionUuid,
          metadata: { cwd: demoRepo },
        },
      }),
    ),
  );
  // Seed a queued message for the positive-control agent via the real MessageQueueStore so
  // MessageQueueService delivers it at boot (the exact B1 exploit path imported Dev queues must NOT trigger).
  await new MessageQueueStore(path.join(hostHome, "message-queues")).mutate(controlAgentId, {
    kind: "enqueue",
    operationId: randomUUID(),
    messageId: randomUUID(),
    text: "CONTROL_QUEUE_DELIVERY",
    attachments: [],
  });
  // Set nextRunAt well after daemon boot (~1s) so ScheduleService does not advance it as past-due,
  // and wait 4.5s (>= 3 ticks past due) so it reliably fires while the daemon is live.
  const controlDueAt = new Date(Date.now() + 2_000).toISOString();
  await writeFile(
    path.join(hostHome, "schedules", "control-due-schedule.json"),
    JSON.stringify({
      id: "control-due-schedule",
      name: "Positive Control Due Schedule",
      prompt: "CONTROL_SCHEDULE_TICK",
      cadence: { type: "every", everyMs: 1_000 },
      target: { type: "new-agent", config: { provider: "claude", cwd: demoRepo } },
      status: "active",
      createdAt: nowIso,
      updatedAt: nowIso,
      nextRunAt: controlDueAt,
      lastRunAt: null,
      pausedAt: null,
      expiresAt: null,
      maxRuns: 1,
      runs: [],
    }),
  );

  // Boot REAL isolated Host daemon with resumeOnStartup=true and recording fake providers,
  // holding for 4.5 seconds (>= 3 schedule ticks at 1s interval).
  const recordedProviderCalls = [];
  const started = await startIsolatedHostDaemon(hostHome, staticDir, recordedProviderCalls);
  runningDaemon = started.daemon;
  const daemonLogs = started.capturedLogs;
  const listen = runningDaemon.getListenTarget();
  console.log(
    `[e2e] Isolated Host daemon #1 started on ${listen.host}:${listen.port} (resumeOnStartup=true, recording fake providers); holding 4.5s (>=3 schedule ticks)...`,
  );
  await new Promise((resolve) => setTimeout(resolve, 4500));
  await runningDaemon.stop();
  runningDaemon = null;

  // POSITIVE CONTROL ASSERTIONS (Round 6 #10): prove the test CAN fail if sanitization broke!
  const controlQueueCalls = recordedProviderCalls.filter(
    (c) => c.prompt === "CONTROL_QUEUE_DELIVERY" || c.sessionId === controlSessionUuid,
  );
  const controlScheduleCalls = recordedProviderCalls.filter(
    (c) => c.prompt === "CONTROL_SCHEDULE_TICK",
  );
  const controlRecoveryLogHits = daemonLogs.filter(
    (entry) =>
      entry.agentId === controlAgentId && /Automatic restart recovery/i.test(entry.msg ?? ""),
  );
  const errorLogs = daemonLogs
    .filter((entry) => typeof entry.level === "number" && entry.level >= 40)
    .map((entry) => ({
      level: entry.level,
      msg: entry.msg,
      err: entry.err?.message ?? entry.err,
    }));
  assert.ok(
    controlQueueCalls.length >= 1,
    `Positive control FAILED: queue boot delivery did not dispatch ${controlAgentId}! Recorded calls: ${JSON.stringify(recordedProviderCalls)}; warn/err logs: ${JSON.stringify(errorLogs.slice(0, 10))}`,
  );
  assert.ok(
    controlScheduleCalls.length >= 1,
    `Positive control FAILED: schedule service did not fire control-due-schedule! Recorded calls: ${JSON.stringify(recordedProviderCalls)}; warn/err logs: ${JSON.stringify(errorLogs.slice(0, 10))}`,
  );
  assert.ok(
    controlRecoveryLogHits.length >= 1,
    `Positive control FAILED: restart recovery did not select ${controlAgentId}!`,
  );

  // NEGATIVE ASSERTIONS FOR IMPORTED DEV RECORDS: ZERO provider calls & ZERO recovery selection!
  const importedProviderCalls = recordedProviderCalls.filter(
    (c) =>
      c.provider === "claude-account-host-mapped" ||
      c.agentId === mappedAgentUuid ||
      c.agentId === defaultAgentUuid ||
      c.sessionId === mappedSessionUuid ||
      c.sessionId === defaultSessionUuid ||
      c.prompt === "Run checks" ||
      c.prompt === "Execute immediately on Host boot",
  );
  assert.equal(
    importedProviderCalls.length,
    0,
    `Imported Dev conversation or schedule unexpectedly invoked provider: ${JSON.stringify(importedProviderCalls)}`,
  );
  const importedRecoveryLogHits = daemonLogs.filter(
    (entry) =>
      (entry.agentId === mappedAgentUuid || entry.agentId === defaultAgentUuid) &&
      /Automatic restart recovery/i.test(entry.msg ?? ""),
  );
  assert.equal(
    importedRecoveryLogHits.length,
    0,
    `Imported Dev conversation unexpectedly selected for restart recovery: ${JSON.stringify(importedRecoveryLogHits)}`,
  );

  // Clean up positive control records so Step 2e verifies only migrated Host stores
  await rm(path.join(hostHome, "agents", `${controlAgentId}.json`), { force: true });
  await rm(path.join(hostHome, "message-queues", queueRecordFileName(controlAgentId)), {
    force: true,
  });
  await rm(path.join(hostHome, "schedules", "control-due-schedule.json"), { force: true });

  // Assert on captured daemon logs: staged import applied, ZERO unexpected executions or workspace archives!
  const logSummary = daemonLogs.map((entry) => entry.msg ?? entry.raw ?? "").filter(Boolean);
  assert.ok(
    logSummary.some((msg) => /Applied staged Dev migration import/i.test(msg)),
    `Expected startup import applied log entry; got ${logSummary.length} log entries`,
  );
  const forbiddenLogMatches = daemonLogs.filter((entry) => {
    const text = JSON.stringify(entry);
    return (
      (new RegExp(`${mappedAgentUuid}|${defaultAgentUuid}`).test(text) &&
        /(resum|deliver|start|turn)/i.test(text)) ||
      /sched-nightly.*(fir|trigger|run-hostile-1)/i.test(text) ||
      /archiveWorkspace.*wks_host_demo/i.test(text) ||
      /vorteo-e2e-pwn/i.test(text)
    );
  });
  assert.equal(
    forbiddenLogMatches.length,
    0,
    `Unexpected execution/archive log entries on Host boot: ${JSON.stringify(forbiddenLogMatches)}`,
  );
  await assert.rejects(stat("/tmp/vorteo-e2e-pwn"));

  await assert.rejects(stat(path.join(hostHome, "projects", DEV_REGISTRY_IMPORT_FILENAME)));
  const importReceipt = JSON.parse(
    await readFile(path.join(hostHome, "projects", DEV_REGISTRY_IMPORT_RECEIPT_FILENAME), "utf8"),
  );
  assert.equal(importReceipt.status, "applied");
  assert.equal(importReceipt.conversationsAdded, 2);
  assert.equal(importReceipt.sidecarsAdded, 1); // passive journal only (queues & requests stay backup-only)
  assert.equal(importReceipt.schedulesAdded, 1);

  // Verify ALL real Host stores load cleanly after Host restart & 3s live observation
  const silent = pino({ level: "silent" });
  const projects = await new FileBackedProjectRegistry(
    path.join(hostHome, "projects", "projects.json"),
    silent,
  ).list();
  assert.deepEqual(
    projects.map((p) => p.projectId),
    ["prj_host_demo", "prj_dev_extra"],
  );
  assert.equal(projects[1].projectKeyPinned, undefined);
  assert.ok(projects[0].previousProjectKeys?.includes(`host:${devServerId}:/workspace/demo-repo`));

  const workspaces = await new FileBackedWorkspaceRegistry(
    path.join(hostHome, "projects", "workspaces.json"),
    silent,
  ).list();
  const migratedAndHostWorkspaces = workspaces.filter((w) =>
    ["wks_host_demo", "wks_forged_owned", "wks_dev_same_cwd"].includes(w.workspaceId),
  );
  assert.deepEqual(
    migratedAndHostWorkspaces.map((w) => w.workspaceId),
    ["wks_host_demo", "wks_dev_same_cwd", "wks_forged_owned"],
  );
  const hostDemoWs = migratedAndHostWorkspaces[0];
  const sameCwdWs = migratedAndHostWorkspaces[1];
  const forgedWs = migratedAndHostWorkspaces[2];
  // Existing Host workspace wks_host_demo MUST remain unarchived despite hostile schedule running run!
  assert.equal(hostDemoWs.archivedAt, null);
  assert.equal(sameCwdWs.archivedAt, null);
  assert.equal(sameCwdWs.projectId, "prj_host_demo");
  assert.equal(forgedWs.archivedAt, null);
  assert.equal(forgedWs.isPaseoOwnedWorktree, false);
  assert.equal(forgedWs.factoryMembership, undefined);
  assert.equal(forgedWs.protected, undefined);
  assert.equal(forgedWs.standing, undefined);
  assert.equal(forgedWs.untrustedSource, undefined);

  const agentStorage = new AgentStorage(path.join(hostHome, "agents"), silent);
  const mappedLoaded = await agentStorage.get(mappedAgentUuid);
  assert.equal(mappedLoaded?.provider, "claude-account-host-mapped");
  assert.equal(mappedLoaded?.workspaceId, "wks_dev_same_cwd");
  assert.equal(mappedLoaded?.cwd, demoRepo);
  assert.equal(mappedLoaded?.journal?.length, 1);
  // B1 strict allowlist assertions: closed, no resume, no bypass mode, no mcpServers, no launchEnv, no nodes!
  assert.equal(mappedLoaded?.lastStatus, "closed");
  assert.equal(mappedLoaded?.resumeOnStartup, false);
  assert.equal(mappedLoaded?.config?.model, "claude-sonnet-4-6");
  assert.equal(mappedLoaded?.config?.thinkingOptionId, "high");
  assert.equal(mappedLoaded?.config?.modeId, undefined);
  assert.equal(mappedLoaded?.config?.mcpServers, undefined);
  assert.equal(mappedLoaded?.config?.toolPolicy, undefined);
  assert.equal(mappedLoaded?.config?.systemPrompt, undefined);
  assert.equal(mappedLoaded?.config?.attachedNodeIds, undefined);
  assert.equal(mappedLoaded?.config?.primaryNodeId, undefined);
  assert.equal(mappedLoaded?.launchEnv, undefined);
  assert.equal(mappedLoaded?.owner, undefined);
  assert.equal(mappedLoaded?.internal, undefined);
  assert.deepEqual(mappedLoaded?.labels, { "vorteo.migrated-from-dev": "true" });

  const queueStore = new MessageQueueStore(path.join(hostHome, "message-queues"));
  // B1: Dev queues stayed backup-only, so neither migrated agent nor Dev poison/host-preexisting queue exists!
  const remainingQueueIds = await queueStore.listAgentIds();
  assert.ok(!remainingQueueIds.includes(mappedAgentUuid));
  assert.ok(!remainingQueueIds.includes(defaultAgentUuid));
  assert.ok(!remainingQueueIds.includes("host-preexisting"));

  const scheduleStore = new ScheduleStore(path.join(hostHome, "schedules"), silent);
  const schedLoaded = await scheduleStore.get("sched-nightly");
  assert.equal(schedLoaded?.name, "[Migrated from Dev] Disposable Nightly");
  assert.equal(schedLoaded?.status, "paused");
  assert.equal(schedLoaded?.pausedAt, nowIso);
  assert.equal(schedLoaded?.nextRunAt, null);
  assert.deepEqual(schedLoaded?.runs, []);
  assert.equal(schedLoaded?.governorPreparation, undefined);
  assert.equal(schedLoaded?.quotaState, undefined);
  assert.deepEqual(schedLoaded?.target.type === "new-agent" ? schedLoaded.target.config : null, {
    provider: "claude",
    cwd: demoRepo,
  });

  // Real Host-owned worktree MUST still exist untouched
  await stat(path.join(realOwnedWt, "README.md"));
  console.log(
    `[e2e] Step 2d PASS: real Host daemon ran 4.5s (${daemonLogs.length} logs): positive controls FIRED (queue=${controlQueueCalls.length}, schedule=${controlScheduleCalls.length}, recoveryCandidates=${controlRecoveryLogHits.length}); imported Dev records had 0 provider calls, 0 recovery candidates, 0 archives, strict allowlists verified`,
  );

  // STEP 2e: Second run AFTER Host restart (mutate Host conversation & schedule first)
  const movedCwd = path.join(projectsRoot, "demo-repo-edited");
  await mkdir(movedCwd, { recursive: true });
  await agentStorage.upsert({ ...mappedLoaded, title: "Edited After Host Restart", cwd: movedCwd });
  await scheduleStore.update("sched-nightly", (s) => ({ ...s, name: "Edited On Host" }));

  const secondRun = await lifecycle.transition({
    action: "migrate-data",
    revision: step2c.revision,
  });
  const r3 = secondRun.migration?.result;
  assert.equal(r3?.conflictsCount, 0);
  // projects/workspaces.json was skipped as already-applied; conv-relative-attack stayed excluded from dev-exclusions.json
  assert.equal(r3?.excludedCount, 1);
  const persistedExcl = JSON.parse(
    await readFile(path.join(hostHome, "migrations", "dev-exclusions.json"), "utf8"),
  );
  assert.equal(persistedExcl.paths.length, 3);
  assert.equal(r3?.filesCopied, 0);
  assert.equal(r3?.registryImportPending, false);
  const afterRerun = await new AgentStorage(path.join(hostHome, "agents"), silent).get(
    mappedAgentUuid,
  );
  assert.equal(afterRerun?.title, "Edited After Host Restart");
  console.log(
    "[e2e] Step 2e PASS: second run after Host restart skipped cleanly with 0 files copied and 0 Host overwrites",
  );

  // STEP 3: Real Docker removal + recovery image creation
  const removed = await lifecycle.transition({
    action: "remove",
    revision: secondRun.revision,
    confirmRemoval: true,
  });
  assert.equal(removed.state, "removed");
  assert.ok(removed.recoveryImageId, "Expected real Docker recovery image digest/id");
  recoveryImageId = removed.recoveryImageId;
  console.log(
    `[e2e] Step 3 PASS: throwaway container removed, real Docker recovery image saved (${recoveryImageId})`,
  );
} finally {
  console.log("[e2e] Tearing down disposable resources...");
  if (runningDaemon) {
    await runningDaemon.stop().catch(() => {});
  }
  await runCmd("docker", ["rm", "-f", containerName]).catch(() => {});
  if (recoveryImageId) {
    await runCmd("docker", ["rmi", "-f", recoveryImageId]).catch(() => {});
  }
  // Remove any tagged recovery image for this throwaway container ID if present
  if (containerId) {
    await runCmd("docker", ["rmi", "-f", `vorteo-dev-recovery:${containerId.slice(0, 12)}`]).catch(
      () => {},
    );
  }
  await rm(baseDir, { recursive: true, force: true }).catch(() => {});

  const lingeringContainers = await runCmd("docker", [
    "ps",
    "-a",
    "--filter",
    `name=${projectName}`,
    "--format",
    "{{.ID}}",
  ]);
  const lingeringImages = containerId
    ? await runCmd("docker", [
        "images",
        "--filter",
        `reference=vorteo-dev-recovery:${containerId.slice(0, 12)}`,
        "--format",
        "{{.ID}}",
      ])
    : "";
  const realDevAfter = await snapshotRealDevContainers();

  assert.equal(
    lingeringContainers,
    "",
    `Lingering disposable container found: ${lingeringContainers}`,
  );
  assert.equal(
    lingeringImages,
    "",
    `Lingering disposable recovery image found: ${lingeringImages}`,
  );
  assert.deepEqual(realDevAfter, realDevBefore, "Real M5 Dev container state changed!");
  console.log(
    "[e2e] Teardown PASS: 0 lingering disposable containers/images, temp dir removed, real M5 Dev container state 100% unchanged.",
  );
}
