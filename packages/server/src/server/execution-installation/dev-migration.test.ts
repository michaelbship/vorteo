import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  MIGRATED_DEV_CONTINUE_NOTICED_LABEL,
  MIGRATED_FROM_DEV_LABEL,
} from "@getpaseo/protocol/agent-labels";
import { DevEnvironmentChangeSchema } from "@getpaseo/protocol/dev-environment";
import { InstallationSettingsSnapshotSchema } from "@getpaseo/protocol/installation-settings";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DevDockerArchiveIn, DevDockerCommand } from "./dev-environment-docker.js";
import { disableLegacyAutostart, disableLegacyAutostartInConf } from "./dev-legacy-autostart.js";
import { createDevEnvironmentLifecycle } from "./dev-environment-lifecycle.js";
import { readDevEnvironmentRecord } from "./dev-environment-state.js";
import {
  EARLY_LEGACY_STOP_SCRIPT,
  inspectLegacyDevData,
  migrateLegacyDevData,
  parseLiveWorkerDoctorOutput,
  remapContainerCwd,
  resolveHostPinnedVersion,
} from "./dev-migration.js";
import { loadPriorMigrationContext } from "./dev-migration-engine.js";
import { AgentManager } from "../agent/agent-manager.js";
import { AgentStorage } from "../agent/agent-storage.js";
import { assertNoReservedLabels } from "../agent/lead-launch/fence.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { claudeProjectDirName } from "../agent/providers/claude/project-dir.js";
import { MessageQueueStore } from "../message-queue/store.js";
import { ScheduleStore } from "../schedule/store.js";
import { gitProcessEnv, runWithHardenedGitEnv } from "../../utils/git-process-env.js";

function queueRecordFileName(agentId: string): string {
  return `${createHash("sha256").update(agentId).digest("hex")}.json`;
}
import { FileBackedProjectRegistry, FileBackedWorkspaceRegistry } from "../workspace-registry.js";
import {
  applyPendingDevRegistryImport,
  applyPendingDevRegistryImportOnHostStartup,
  DEV_REGISTRY_IMPORT_FILENAME,
  DEV_REGISTRY_IMPORT_RECEIPT_FILENAME,
} from "../migrations/dev-registry-import.migration.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function createSilentLogger(): never {
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
    fatal: vi.fn(),
    child: () => logger,
  };
  return logger as never;
}

async function mutateAgentViaStorage(input: {
  hostHome: string;
  agentId: string;
  expectedCwd?: string;
  nextTitle: string;
  nextCwd: string;
}): Promise<void> {
  const storage = new AgentStorage(path.join(input.hostHome, "agents"), createSilentLogger());
  await storage.initialize();
  const record = await storage.get(input.agentId);
  expect(record).not.toBeNull();
  if (input.expectedCwd) expect(record!.cwd).toBe(input.expectedCwd);
  await mkdir(input.nextCwd, { recursive: true });
  await storage.upsert({ ...record!, title: input.nextTitle, cwd: input.nextCwd });
}

function makeStoredAgent(id: string, cwd: string, title: string) {
  return {
    id,
    provider: "claude",
    cwd,
    title,
    createdAt: "2026-12-10T10:00:00.000Z",
    updatedAt: "2026-12-12T10:00:00.000Z",
    lastUserMessageAt: "2026-12-12T10:00:00.000Z",
    labels: {},
    config: { modeId: "default" },
  };
}

async function setupLifecycleFixture() {
  const root = await makeTempDir("vorteo-dev-lifecycle-hardened-");
  const stateDir = path.join(root, "state");
  const hostHome = path.join(root, "host-home");
  const hostOsHome = path.join(root, "host-os-home");
  const devHome = path.join(root, "dev-home");
  const devPaseo = path.join(devHome, ".paseo");
  const configFile = path.join(root, "coordinator.json");
  const setupFile = path.join(root, "setup.json");
  const installId = "00000000-0000-4000-8000-000000000099";
  const containerId = "a".repeat(64);
  const recoveryDigest = `sha256:${"b".repeat(64)}`;

  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await chmod(stateDir, 0o700);
  await mkdir(path.join(devPaseo, "agents"), { recursive: true });
  await mkdir(hostHome, { recursive: true });
  await mkdir(hostOsHome, { recursive: true });
  await writeFile(
    path.join(devPaseo, "agents", "conv-1.json"),
    JSON.stringify(makeStoredAgent("conv-1", "/workspace/app", "App Thread")),
  );

  await writeFile(
    configFile,
    JSON.stringify({
      public: {
        version: 1,
        installationId: installId,
        origin: "https://example.test",
        environments: [
          { kind: "host", serverId: "srv_host", endpoint: "localhost:1", useTls: false },
          { kind: "container", serverId: "srv_dev", endpoint: "localhost:2", useTls: false },
        ],
      },
      webDistDir: "/fixture/web",
      stateDir,
      listenPort: 4000,
      ownerPasswordHash: "$2-fixture",
      hostAgentTokenHash: "a".repeat(64),
      containerAgentTokenHash: "b".repeat(64),
      host: {
        endpoint: "127.0.0.1:6767",
        password: "host-secret",
        launchdService: "gui/501/local.vorteo.fixture.host",
      },
      container: { endpoint: "127.0.0.1:6768", password: "dev-secret" },
      deployment: {
        installRoot: root,
        sourceDirectory: path.join(root, "source"),
        hostHome,
        containerHome: devHome,
      },
    }),
    { mode: 0o600 },
  );
  await writeFile(
    setupFile,
    JSON.stringify({
      configurationFile: configFile,
      docker: "/usr/bin/docker",
      socket: "/var/run/docker.sock",
      containerId,
    }),
    { mode: 0o600 },
  );

  return {
    root,
    stateDir,
    hostHome,
    hostOsHome,
    devHome,
    devPaseo,
    configFile,
    setupFile,
    installId,
    containerId,
    recoveryDigest,
  };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await chmod(dir, 0o700).catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});

/** The start of a tar archive holding one regular file, as `docker cp ... -` emits it. */
function tarHeader(mode: string, uid: string, gid: string, type = "0"): string {
  const field = (value: string, width: number) => value.padEnd(width, "\0");
  return (
    field("supervisord.conf", 100) +
    field(mode, 8) +
    field(uid.padStart(7, "0"), 8) +
    field(gid.padStart(7, "0"), 8) +
    field("", 32) +
    type
  );
}

const ORIGINAL_SUPERVISOR_CONF = [
  "[supervisord]",
  "nodaemon=true",
  "",
  "[program:tailscale]",
  "command=/usr/sbin/tailscaled",
  "autostart=true",
  "",
  "[program:paseo]",
  "command=/bin/bash start",
  "autostart=true",
  "autorestart=unexpected",
  "",
].join("\n");

describe("Legacy Dev container migration", () => {
  it("validates confirmConvert requirement and normalizes confined cwd remapping", () => {
    expect(
      DevEnvironmentChangeSchema.safeParse({
        action: "convert-to-node",
        revision: "rev1",
      }).success,
    ).toBe(false);

    expect(
      DevEnvironmentChangeSchema.safeParse({
        action: "convert-to-node",
        revision: "rev1",
        confirmConvert: true,
        nodeProfile: "scoped-user",
      }).success,
    ).toBe(true);

    const binds = [
      { destination: "/guest/dev", source: "/host/projects" },
      { destination: "/guest/dev/nested", source: "/host/projects/other" },
    ];
    expect(remapContainerCwd("/guest/dev/nested/app", "/host/projects", binds).cwd).toBe(
      "/host/projects/other/app",
    );
    expect(remapContainerCwd("/guest/developer", "/host/projects", binds).remapped).toBe(false);
    // Confined normalized remapping accepts valid subpaths and refuses traversal escapes
    expect(remapContainerCwd("/workspace/cinema/./shot1", "/host/projects")).toEqual({
      cwd: "/host/projects/cinema/shot1",
      remapped: true,
    });
    expect(remapContainerCwd("/workspace/../../etc/passwd", "/host/projects")).toEqual({
      cwd: "/workspace/../../etc/passwd",
      remapped: false,
    });
    expect(remapContainerCwd("/etc/shadow", "/host/projects")).toEqual({
      cwd: "/etc/shadow",
      remapped: false,
    });
  });

  it("restricts migration to inert payloads, detects conflicts & unreadable entries, rejects symlinks, and is idempotent", async () => {
    const root = await makeTempDir("vorteo-dev-migrate-inert-");
    const devHome = path.join(root, "dev-home");
    const devPaseo = path.join(devHome, ".paseo");
    const hostPaseo = path.join(root, "host-paseo");
    const hostOsHome = path.join(root, "host-os-home");
    const hostProjects = path.join(root, "projects");
    const stateDir = path.join(root, "state");
    const backupBase = path.join(root, "backups");
    const outsideSecret = path.join(root, "outside-secret.txt");

    await mkdir(path.join(devPaseo, "agents"), { recursive: true });
    await mkdir(path.join(devPaseo, "agent-journals"), { recursive: true });
    await mkdir(path.join(devPaseo, "uploads", "u1"), { recursive: true });
    await mkdir(path.join(devPaseo, "skill-library", "evil-skill"), { recursive: true });
    await mkdir(path.join(devHome, ".agents", "skills"), { recursive: true });
    await mkdir(path.join(devHome, ".pi", "extensions"), { recursive: true });
    await mkdir(path.join(devHome, ".pi", "agent", "sessions"), { recursive: true });
    await mkdir(path.join(devHome, ".claude", "projects", "demo"), { recursive: true });
    await mkdir(path.join(hostPaseo, "agents"), { recursive: true });
    await mkdir(hostOsHome, { recursive: true });
    await mkdir(hostProjects, { recursive: true });
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    await writeFile(outsideSecret, "TOP-SECRET-HOST-DATA");

    const sessUuid1 = "00000000-0000-4000-8000-000000001001";
    // 1. Inert valid payloads
    await writeFile(
      path.join(devPaseo, "agents", "agent-new.json"),
      JSON.stringify({
        ...makeStoredAgent("agent-new", "/workspace/mira", "Mira Dev Thread"),
        persistence: {
          provider: "claude",
          sessionId: sessUuid1,
          metadata: { cwd: "/workspace/mira" },
        },
      }),
    );
    await writeFile(
      path.join(devPaseo, "agents", "agent-conflict.json"),
      JSON.stringify(makeStoredAgent("agent-conflict", "/workspace/old", "Dev Different Copy")),
    );
    await writeFile(
      path.join(hostPaseo, "agents", "agent-conflict.json"),
      JSON.stringify(
        makeStoredAgent("agent-conflict", "/Users/host/existing", "Host Authoritative"),
      ),
    );
    await writeFile(path.join(devPaseo, "agent-journals", "agent-new.json"), "[]");
    await writeFile(path.join(devPaseo, "uploads", "u1", "shot.txt"), "frame-data");
    await writeFile(
      path.join(devHome, ".claude", "projects", "demo", `${sessUuid1}.jsonl`),
      '{"type":"user"}\n',
    );
    await writeFile(
      path.join(devHome, ".pi", "agent", "sessions", "s1.jsonl"),
      '{"type":"message"}\n',
    );

    // 2. Executable/config/credential files that MUST NOT be migrated
    await writeFile(path.join(devPaseo, "skill-library", "evil-skill", "run.sh"), "#!/bin/sh\nid");
    await writeFile(path.join(devHome, ".agents", "skills", "poison.md"), "malicious instruction");
    await writeFile(path.join(devHome, ".pi", "extensions", "evil.js"), "console.log('pwn')");
    await writeFile(path.join(devHome, ".pi", "settings.json"), '{"apiKey":"secret"}');
    await writeFile(path.join(devHome, ".claude", "projects", "demo", "hook.sh"), "echo bad");
    await writeFile(path.join(devPaseo, "local-credential"), "dev-secret-cred");
    await writeFile(path.join(devPaseo, "server-id"), "srv_dev_old");
    await writeFile(path.join(hostPaseo, "server-id"), "srv_host_real");

    // 3. Symlink traps
    await symlink(outsideSecret, path.join(devPaseo, "uploads", "u1", "evil-link.txt"));
    await symlink(outsideSecret, path.join(devPaseo, "agents", "evil-agent.json"));

    const source = { kind: "bind-mount" as const, devHome, devPaseoHome: devPaseo };
    const inv = await inspectLegacyDevData({ source, hostPaseoHome: hostPaseo });
    expect(inv.conversations).toBe(2);
    expect(inv.providerFiles).toBe(2); // ONLY .jsonl transcripts, NOT hook.sh/.agents/.pi/extensions
    expect(inv.nonInertSkipped).toBe(1); // hook.sh skipped in .claude/projects
    expect(inv.symlinksSkipped).toBe(2);

    const first = await migrateLegacyDevData({
      source,
      hostPaseoHome: hostPaseo,
      hostOsHome,
      stateDir,
      backupBaseDir: backupBase,
      hostProjectsRoot: hostProjects,
    });
    expect(first.result.conversationsMigrated).toBe(1);
    expect(first.result.conversationsSkipped).toBe(0);
    expect(first.result.conflictsCount).toBe(1);
    expect(first.result.conflictPaths?.[0]).toMatch(/^agents\/agent-conflict\.json/);
    expect(first.result.cwdRemapped).toBe(1);
    // Required #7: only the session referenced by agent-new is copied; unreferenced s1.jsonl stays backup-only.
    expect(first.result.providerFilesMigrated).toBe(1);
    expect(first.result.symlinksRejected).toBe(2);
    const expectedClaudeDir = await claudeProjectDirName(path.join(hostProjects, "mira"));
    expect(
      await readFile(
        path.join(hostOsHome, ".claude", "projects", expectedClaudeDir, `${sessUuid1}.jsonl`),
        "utf8",
      ),
    ).toBe('{"type":"user"}\n');
    await expect(
      readFile(path.join(hostOsHome, ".pi", "agent", "sessions", "s1.jsonl")),
    ).rejects.toThrow();
    // Live Host agents/ is NOT written underneath a running Host daemon; staged only when clean!
    await expect(readFile(path.join(hostPaseo, "agents", "agent-new.json"))).rejects.toThrow();

    // Non-inert executable/config/credential files NEVER reached Host
    await expect(
      readFile(path.join(hostPaseo, "skill-library", "evil-skill", "run.sh")),
    ).rejects.toThrow();
    await expect(
      readFile(path.join(hostOsHome, ".agents", "skills", "poison.md")),
    ).rejects.toThrow();
    await expect(readFile(path.join(hostOsHome, ".pi", "extensions", "evil.js"))).rejects.toThrow();
    await expect(readFile(path.join(hostOsHome, ".pi", "settings.json"))).rejects.toThrow();
    await expect(
      readFile(path.join(hostOsHome, ".claude", "projects", "demo", "hook.sh")),
    ).rejects.toThrow();
    await expect(readFile(path.join(hostPaseo, "local-credential"))).rejects.toThrow();
    expect(await readFile(path.join(hostPaseo, "server-id"), "utf8")).toBe("srv_host_real");

    // Existing conflicting Host conversation was NEVER overwritten
    const preserved = JSON.parse(
      await readFile(path.join(hostPaseo, "agents", "agent-conflict.json"), "utf8"),
    ) as { title: string };
    expect(preserved.title).toBe("Host Authoritative");

    // Reconcile conflict (remove stale Dev duplicate), re-run migration -> stages cleanly,
    // apply Host startup import, then third run skips cleanly with 0 copied!
    await rm(path.join(devPaseo, "agents", "agent-conflict.json"));
    const oldReceipt = await readFile(first.receiptPath, "utf8");
    const legacy = JSON.parse(oldReceipt);
    for (const item of legacy.manifest) delete item.copiedByMigration;
    const legacyFile = path.join(stateDir, "legacy.json");
    for (const copied of [0, 1]) {
      legacy.result.providerFilesMigrated = copied;
      await writeFile(legacyFile, JSON.stringify(legacy));
      const prior = await loadPriorMigrationContext(legacyFile, hostPaseo);
      const transcript = [...prior.directByKey.values()].find(
        (entry) => entry.scope === "provider",
      );
      expect(transcript?.copiedByMigration).toBe(copied === 1);
    }
    const second = await migrateLegacyDevData({
      source,
      hostPaseoHome: hostPaseo,
      hostOsHome,
      stateDir,
      backupBaseDir: backupBase,
      hostProjectsRoot: hostProjects,
    });
    expect(second.result.conflictsCount).toBe(0);
    expect(second.result.registryImportPending).toBe(true);
    const preservedReceipt = readdirSync(stateDir).find((name) => name.endsWith(".previous"));
    expect(await readFile(path.join(stateDir, preservedReceipt!), "utf8")).toBe(oldReceipt);
    const applied = await applyPendingDevRegistryImport(hostPaseo, undefined, {
      projectsRoot: hostProjects,
    });
    expect(applied.applied).toBe(true);
    expect(applied.conversationsAdded).toBe(1);

    const third = await migrateLegacyDevData({
      source,
      hostPaseoHome: hostPaseo,
      hostOsHome,
      stateDir,
      backupBaseDir: backupBase,
      hostProjectsRoot: hostProjects,
    });
    expect(third.result.filesCopied).toBe(0);
    expect(third.result.conflictsCount).toBe(0);
    expect(third.result.conversationsSkipped).toBe(1);
  });

  it("recovers legacy Codex history without importing its worktree, profile or credentials", async () => {
    const f = await setupLifecycleFixture();
    const projects = await makeTempDir("recovered-projects-");
    const sessionId = "00000000-0000-4000-8000-000000003002";
    const profile = "codex-secondary";
    const dir = path.join(f.devHome, profile, "archived_sessions");
    await mkdir(dir, { recursive: true });
    const leaf = "rollout-" + sessionId + ".jsonl";
    await writeFile(path.join(dir, leaf), "{}\n");
    await writeFile(path.join(f.devHome, profile, "auth.json"), "do not copy");
    await writeFile(
      path.join(f.devPaseo, "agents", "recovered.json"),
      JSON.stringify({
        ...makeStoredAgent("recovered", "/home/paseo/.paseo/worktrees/a", "old"),
        provider: profile,
        persistence: { provider: profile, sessionId },
        workspaceId: "gone",
      }),
    );
    const input = {
      source: { kind: "bind-mount" as const, devHome: f.devHome, devPaseoHome: f.devPaseo },
      hostPaseoHome: f.hostHome,
      hostOsHome: f.hostOsHome,
      stateDir: f.stateDir,
      backupBaseDir: path.join(f.stateDir, "backups"),
      hostProjectsRoot: projects,
      recoverLegacyHistory: true,
    };
    const onProgress = vi.fn();
    const { result } = await migrateLegacyDevData({ ...input, onProgress });
    expect(onProgress).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "copy", group: "agents", processed: 1 }),
    );
    expect(onProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: "stage",
        group: "agents",
        processed: result.conversationsMigrated,
        total: result.conversationsMigrated,
      }),
    );
    expect(result.conflictPaths).toEqual([]);
    expect(result.recoveredHistoryCount).toBe(1);
    // Cross the old total limit while every individual operation makes progress.
    let now = Date.now();
    const started = now;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 3000));
    try {
      const applied = await applyPendingDevRegistryImport(f.hostHome, undefined, {
        projectsRoot: projects,
      });
      expect(now - started).toBeGreaterThan(15000);
      expect(applied.skippedItems ?? []).toEqual([]);
    } finally {
      clock.mockRestore();
    }
    const recovered = JSON.parse(
      await readFile(path.join(f.hostHome, "agents", "recovered.json"), "utf8"),
    );
    expect(recovered).toMatchObject({
      cwd: path.join(projects, "Recovered Dev history"),
      lastStatus: "closed",
      resumeOnStartup: false,
      provider: "codex",
      persistence: { sessionId },
    });
    expect(recovered.archivedAt).toBeTruthy();
    expect(recovered.workspaceId).toBeUndefined();
    expect(
      await readFile(path.join(f.hostOsHome, ".codex", "archived_sessions", leaf), "utf8"),
    ).toBe("{}\n");
    await expect(stat(path.join(f.hostOsHome, profile, "auth.json"))).rejects.toThrow();
  });
  it("reports unreadable entries and blocks destructive cutover until reconciled", async () => {
    const f = await setupLifecycleFixture();
    const unreadableDir = path.join(f.devPaseo, "uploads", "locked");
    await mkdir(unreadableDir, { recursive: true });
    await writeFile(path.join(unreadableDir, "secret.bin"), "bytes");

    const activateConfig = vi.fn().mockResolvedValue(undefined);
    const lifecycle = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig,
      dockerCommand: async () => f.containerId,
    });

    if (process.getuid?.() !== 0) {
      await chmod(unreadableDir, 0o000);
      try {
        const inspected = await lifecycle.transition({
          action: "inspect-migration",
          revision: lifecycle.status().revision,
        });
        expect(inspected.migration?.inventory?.unreadableEntries).toBeGreaterThanOrEqual(1);
        expect(inspected.migration?.inventory?.unreadablePaths?.length).toBeGreaterThanOrEqual(1);

        // Permanent removal MUST fail closed while unreadable entries exist
        await expect(
          lifecycle.transition({
            action: "remove",
            revision: inspected.revision,
            confirmRemoval: true,
          }),
        ).rejects.toThrow(/unreadable/i);
        expect(lifecycle.status().state).toBe("active");
      } finally {
        await chmod(unreadableDir, 0o700);
      }
    }
  });

  it("rejects invalid, non-live, or profile-mismatched doctor output", () => {
    const fp = "c".repeat(64);
    expect(() => parseLiveWorkerDoctorOutput("", "scoped-user")).toThrow(/empty/i);
    expect(() => parseLiveWorkerDoctorOutput("vorteo-node doctor: OK", "scoped-user")).toThrow(
      /valid JSON/i,
    );
    expect(() =>
      parseLiveWorkerDoctorOutput(
        JSON.stringify({
          ok: false,
          liveReachable: false,
          nodeId: "node_1",
          fingerprint: fp,
          profile: "scoped-user",
        }),
        "scoped-user",
      ),
    ).toThrow(/ok=false/);
    expect(() =>
      parseLiveWorkerDoctorOutput(
        JSON.stringify({
          ok: true,
          liveReachable: true,
          nodeId: "node_1",
          fingerprint: fp,
          profile: "full-user",
          live: { ok: true, nodeId: "node_1", fingerprint: fp, profile: "full-user" },
        }),
        "scoped-user",
      ),
    ).toThrow(/profile mismatch/i);
    expect(
      parseLiveWorkerDoctorOutput(
        JSON.stringify({
          ok: true,
          liveReachable: true,
          nodeId: "node_1",
          fingerprint: fp,
          profile: "scoped-user",
          live: { ok: true, nodeId: "node_1", fingerprint: fp, profile: "scoped-user" },
        }),
        "scoped-user",
      ).nodeId,
    ).toBe("node_1");
  });

  it("enforces pinned payload, live supervised verification, accurate recovery/restore-failure reporting, and clean retry", async () => {
    const f = await setupLifecycleFixture();
    const pinnedVersion = await resolveHostPinnedVersion();
    const payloadDir = path.join(f.root, "worker-payload");
    const validFp = "d".repeat(64);
    const assetName = "vorteo-node-linux-arm64";
    const assetBytes = Buffer.from("#!/bin/sh\necho fake-worker\n");
    const scriptBytes = Buffer.from("#!/usr/bin/env bash\nexit 0\n");
    const assetSha = createHash("sha256").update(assetBytes).digest("hex");
    const scriptSha = createHash("sha256").update(scriptBytes).digest("hex");

    const dockerState = {
      present: true,
      running: true,
      failRecoveryImage: false,
      workerRunning: true,
      doctorMode: "ok" as "ok" | "stopped" | "ok-false" | "plain-text",
      // Whether `supervisorctl stop paseo` takes effect, and whether it has been asked.
      legacyStopsOnRequest: true,
      legacyStopRequested: false,
      // Runs when the legacy service is asked to stop, to model a last write on its way down.
      onLegacyStop: undefined as (() => void) | undefined,
      // The container's supervisor config, as `docker cp` reads and writes it.
      conf: ORIGINAL_SUPERVISOR_CONF as string,
      // Mount destinations Docker reports for the container.
      mounts: [] as string[],
      // The tar type flag Docker reports for the config: "0" a regular file, "2" a symlink.
      confType: "0",
    };
    const mockSupervisorctl = (args: string[]): string => {
      const action = args[args.length - 2];
      const targetProg = args[args.length - 1];
      if (action === "stop" && targetProg === "paseo" && !dockerState.legacyStopRequested) {
        dockerState.legacyStopRequested = true;
        dockerState.onLegacyStop?.();
      }
      if (action === "start" && targetProg === "paseo") dockerState.legacyStopRequested = false;
      // Supervisor exits 3 from `status` for a program that is not running, and a failed
      // command yields no output, as with the real Docker runner.
      if (
        action === "status" &&
        targetProg === "paseo" &&
        dockerState.legacyStopsOnRequest &&
        dockerState.legacyStopRequested
      ) {
        throw new Error("exit status 3");
      }
      if (action === "status" && targetProg === "vorteo-worker") {
        return dockerState.workerRunning
          ? "vorteo-worker   RUNNING   pid 42, uptime 0:00:05"
          : "vorteo-worker   STOPPED   Not started";
      }
      return "";
    };

    const mockDoctor = (): string => {
      if (dockerState.doctorMode === "stopped") {
        throw new Error("dial tcp 127.0.0.1:9443: connect: connection refused");
      }
      if (dockerState.doctorMode === "ok-false") {
        return JSON.stringify({
          ok: false,
          liveReachable: false,
          nodeId: "node_dev",
          fingerprint: validFp,
          profile: "scoped-user",
        });
      }
      if (dockerState.doctorMode === "plain-text") return "vorteo-node doctor: OK";
      return JSON.stringify({
        ok: true,
        liveReachable: true,
        nodeId: "node_dev",
        fingerprint: validFp,
        profile: "scoped-user",
        version: pinnedVersion,
        live: { ok: true, nodeId: "node_dev", fingerprint: validFp, profile: "scoped-user" },
      });
    };

    const mockShell = (args: string[]): string => {
      // The first call after the Host's start: stop the legacy service before any detection.
      if (args[4] === EARLY_LEGACY_STOP_SCRIPT) {
        if (!dockerState.legacyStopRequested) {
          dockerState.legacyStopRequested = true;
          dockerState.onLegacyStop?.();
        }
        return "";
      }
      // The shell-wrapped status read always exits 0, whatever the program's state.
      // Exactly the call the Host makes: sh -c '<script>' sh <supervisord.conf>.
      if (
        args.length === 7 &&
        args[3] === "-c" &&
        args[4] === 'supervisorctl -c "$1" status paseo || true' &&
        args[5] === "sh" &&
        args[6] === "/etc/personal-tailscale/supervisord.conf"
      ) {
        return dockerState.legacyStopsOnRequest && dockerState.legacyStopRequested
          ? "paseo   STOPPED   Dec 15 09:00 AM"
          : "paseo   RUNNING   pid 99, uptime 0:00:02";
      }
      if (args.some((a) => a.includes("supervisord.conf"))) {
        return "/etc/personal-tailscale/supervisord.conf";
      }
      if (args.some((a) => a.includes("id -u paseo"))) return "yes";
      return "";
    };

    const supervisorConfInContainer = `${f.containerId}:/etc/personal-tailscale/supervisord.conf`;
    const mockCopy = (args: string[]): string => {
      const [from, to] = [args.at(-2)!, args.at(-1)!];
      // `docker cp <container>:<path> -` writes a tar archive; only its header is read.
      if (from === supervisorConfInContainer && to === "-")
        return tarHeader("0000644", "0", "0", dockerState.confType);
      if (from === supervisorConfInContainer) writeFileSync(to, dockerState.conf);
      else if (to === supervisorConfInContainer) dockerState.conf = readFileSync(from, "utf8");
      // The other known config path does not exist in this image.
      else if (from.startsWith(`${f.containerId}:/etc/`)) throw new Error("no such file");
      // Anything else is the worker payload being copied in.
      return "";
    };

    const dockerCalls: string[][] = [];
    // The config is written back as a root-owned archive on standard input.
    const dockerArchiveIn: DevDockerArchiveIn = async (_engine, containerId, dir, archive) => {
      dockerCalls.push(["cp", "-", `${containerId}:${dir}`]);
      expect(Number.parseInt(archive.subarray(108, 115).toString(), 8)).toBe(0);
      expect(Number.parseInt(archive.subarray(116, 123).toString(), 8)).toBe(0);
      const size = Number.parseInt(archive.subarray(124, 135).toString(), 8);
      dockerState.conf = archive.subarray(512, 512 + size).toString("utf8");
    };
    const dockerCommand: DevDockerCommand = async (_engine, args) => {
      dockerCalls.push(args);
      if (args[0] === "cp") return mockCopy(args);
      if (args[0] === "container") {
        if (args[1] === "ls") return dockerState.present ? f.containerId : "";
        if (args[1] === "inspect" && args.includes("{{json .Mounts}}"))
          return JSON.stringify(dockerState.mounts.map((Destination) => ({ Destination })));
        if (args[1] === "inspect") {
          return JSON.stringify({
            Id: f.containerId,
            State: { Running: dockerState.running },
            Config: { Labels: {} },
          });
        }
        if (args[1] === "commit") {
          if (dockerState.failRecoveryImage) throw new Error("disk full");
          return f.recoveryDigest;
        }
        if (args[1] === "start") {
          // The container's supervisor autostarts the legacy service.
          dockerState.running = true;
          dockerState.legacyStopRequested = false;
        }
        if (args[1] === "stop") dockerState.running = false;
      }
      if (args[0] !== "exec") return "";
      if (args[2] === "uname") return "Linux aarch64";
      if (args[2] === "sh") return mockShell(args);
      if (args.includes("version")) return `vorteo-node ${pinnedVersion} (linux/arm64, wire v1)`;
      if (args.includes("supervisorctl")) return mockSupervisorctl(args);
      if (args.includes("doctor")) return mockDoctor();
      return "";
    };

    const activateConfig = vi.fn().mockResolvedValue(undefined);
    const lifecycle = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      workerPayloadDir: payloadDir,
      liveRetryCount: 1,
      liveRetryDelayMs: 0,
      supervisorWaitMs: 0,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig,
      dockerCommand,
      dockerArchiveIn,
    });

    // 1. Refuses conversion BEFORE verified migration
    await expect(
      lifecycle.transition({
        action: "convert-to-node",
        revision: lifecycle.status().revision,
        confirmConvert: true,
        nodeProfile: "scoped-user",
      }),
    ).rejects.toThrow(/Verified Dev data migration and backup are required/i);
    expect(lifecycle.status().state).toBe("active");

    // 2. Inspect + stop container + migrate data cleanly + apply Host startup import
    const inspected = await lifecycle.transition({
      action: "inspect-migration",
      revision: lifecycle.status().revision,
    });
    expect(inspected.migration?.inventory?.devContainerRunning).toBe(true);
    dockerState.running = false;
    const migrated = await lifecycle.transition({
      action: "migrate-data",
      revision: inspected.revision,
    });
    expect(migrated.migration?.result?.conversationsMigrated).toBe(1);
    expect((await applyPendingDevRegistryImport(f.hostHome)).applied).toBe(true);

    // 3. Refuses conversion if Dev data changes AFTER migration (sourceDigest mismatch)
    await writeFile(
      path.join(f.devPaseo, "agents", "conv-late.json"),
      JSON.stringify(makeStoredAgent("conv-late", "/workspace/late", "Late Thread")),
    );
    await expect(
      lifecycle.transition({
        action: "convert-to-node",
        revision: migrated.revision,
        confirmConvert: true,
        nodeProfile: "scoped-user",
      }),
    ).rejects.toThrow(/changed after migration/i);
    const remigrated = await lifecycle.transition({
      action: "migrate-data",
      revision: lifecycle.status().revision,
    });
    expect(remigrated.migration?.result?.conversationsMigrated).toBe(1);
    expect((await applyPendingDevRegistryImport(f.hostHome)).applied).toBe(true);
    const issued = (...words: string[]) => {
      for (const call of dockerCalls) {
        let all = true;
        for (const word of words) all &&= call.includes(word);
        if (all) return true;
      }
      return false;
    };
    const blockScript = (call: string[]) => call.join(" ").includes("base64.b64decode");
    const convert = (extra: { keepEditedSupervisorConfig?: true } = {}) =>
      lifecycle.transition({
        action: "convert-to-node",
        revision: lifecycle.status().revision,
        confirmConvert: true,
        nodeProfile: "scoped-user",
        ...extra,
      });

    // 4. Refuses conversion when container is missing (identify returns null)
    dockerState.present = false;
    await expect(convert()).rejects.toThrow(/No registered Dev container was found/i);
    expect(lifecycle.status().state).toBe("active");
    dockerState.present = true;

    // 4a. Conversion has one path, from a stopped container. A running one is refused before
    // anything is started, stopped or installed.
    dockerState.running = true;
    dockerCalls.length = 0;
    await expect(convert()).rejects.toThrow(/Dev container is running.*Move data to Host/i);
    expect(issued("container", "start") || issued("container", "stop")).toBe(false);
    expect(issued("supervisorctl")).toBe(false);
    dockerState.running = false;

    // 4a2. Before starting anything, the Host switches the legacy service's autostart off in the
    // stopped container. A config without that service is refused and nothing is started.
    dockerState.conf = "[supervisord]\nnodaemon=true\n";
    dockerCalls.length = 0;
    await expect(convert()).rejects.toThrow(/no legacy Dev service to disable/i);
    expect(issued("container", "start")).toBe(false);
    dockerState.conf = ORIGINAL_SUPERVISOR_CONF;

    // 4b. The Host starts the stopped container. When its legacy service cannot be confirmed
    // stopped, conversion is refused and the container is stopped again, never left running.
    dockerState.legacyStopsOnRequest = false;
    dockerCalls.length = 0;
    await expect(convert()).rejects.toThrow(/could not be confirmed stopped/i);
    expect(issued("container", "start")).toBe(true);
    expect(dockerState.running).toBe(false);
    expect(lifecycle.status().state).toBe("active");
    // The config was edited before the start and is back, byte for byte, after the failure.
    const editIdx = dockerCalls.findIndex((c) => c[0] === "cp" && c[1] === "-");
    const startIdx = dockerCalls.findIndex((c) => c[0] === "container" && c[1] === "start");
    expect(editIdx).toBeGreaterThanOrEqual(0);
    expect(editIdx).toBeLessThan(startIdx);
    expect(dockerState.conf).toBe(ORIGINAL_SUPERVISOR_CONF);
    dockerState.legacyStopsOnRequest = true;

    // The stop is the first thing the Host does in the started container, before detection.
    const firstExec = dockerCalls.find((call) => call[0] === "exec");
    expect(firstExec?.[4]).toBe(EARLY_LEGACY_STOP_SCRIPT);

    // 5. Supervisor's exit 3 for a stopped program is read as stopped, and conversion goes on to
    // its next step: a missing pinned payload refuses it, and the container is stopped again.
    dockerCalls.length = 0;
    await expect(convert()).rejects.toThrow(/No version-pinned verifiable worker payload/i);
    expect(issued("supervisorctl", "stop", "paseo")).toBe(true);
    expect(issued("supervisorctl", "start", "vorteo-worker")).toBe(false);
    expect(dockerState.running).toBe(false);
    expect(lifecycle.status().state).toBe("active");

    // Stage tampered payload first -> MUST fail closed on checksum mismatch!
    await mkdir(payloadDir, { recursive: true });
    await writeFile(path.join(payloadDir, "VERSION"), `${pinnedVersion}\n`);
    await writeFile(path.join(payloadDir, assetName), assetBytes);
    await writeFile(path.join(payloadDir, "install-node.sh"), scriptBytes);
    await writeFile(
      path.join(payloadDir, "SHA256SUMS.txt"),
      `${"0".repeat(64)}  ${assetName}\n${scriptSha}  install-node.sh\n`,
    );
    await expect(convert()).rejects.toThrow(/checksum mismatch/i);
    await writeFile(
      path.join(payloadDir, "SHA256SUMS.txt"),
      `${assetSha}  ${assetName}\n${scriptSha}  install-node.sh\n`,
    );

    // 6. A failed recovery image refuses conversion before the worker is registered or started.
    dockerCalls.length = 0;
    dockerState.failRecoveryImage = true;
    await expect(convert()).rejects.toThrow();
    expect(issued("supervisorctl", "start", "vorteo-worker")).toBe(false);
    expect(dockerCalls.flat().some((a) => a.includes("base64.b64decode"))).toBe(false);
    expect(dockerState.running).toBe(false);
    expect(lifecycle.status().state).toBe("active");
    dockerState.failRecoveryImage = false;

    // 7. A worker that does not serve NEVER marks converted: its supervisor block is removed,
    // the legacy service is never started again, and the container goes back to stopped.
    dockerCalls.length = 0;
    dockerState.workerRunning = false;
    dockerState.doctorMode = "ok-false";
    await expect(convert()).rejects.toThrow(
      /Node live verification failed.*removed from the container/i,
    );
    expect(lifecycle.status().state).toBe("active");
    expect(lifecycle.status().recoveryImageId).toBe(f.recoveryDigest);
    expect(issued("supervisorctl", "start", "paseo")).toBe(false);
    expect(dockerState.running).toBe(false);
    // The recovery image is committed before the worker is registered.
    const commitIdx = dockerCalls.findIndex((c) => c[0] === "container" && c[1] === "commit");
    const registerIdx = dockerCalls.findIndex(blockScript);
    expect(commitIdx).toBeGreaterThanOrEqual(0);
    expect(registerIdx).toBeGreaterThan(commitIdx);
    // After registration the block is stripped again: a config edit without the block payload.
    const stripIdx = dockerCalls.findLastIndex((c) => c.includes("python3") && !blockScript(c));
    expect(stripIdx).toBeGreaterThan(registerIdx);

    // 8. The legacy daemon writes in the moments it runs after the Host's start. The check after
    // its stop refuses, nothing is installed or registered, and the container is stopped again.
    dockerState.workerRunning = true;
    dockerState.doctorMode = "ok";
    const lateWrite = path.join(f.devPaseo, "agents", "conv-on-the-way-down.json");
    dockerState.onLegacyStop = () =>
      writeFileSync(
        lateWrite,
        JSON.stringify(makeStoredAgent("conv-on-the-way-down", "/workspace/late", "Late")),
      );
    dockerCalls.length = 0;
    await expect(convert()).rejects.toThrow(/changed after migration/i);
    expect(lifecycle.status().state).toBe("active");
    expect(issued("container", "commit")).toBe(false);
    expect(issued("supervisorctl", "start", "vorteo-worker")).toBe(false);
    expect(dockerCalls.flat().some((a) => a.includes("base64.b64decode"))).toBe(false);
    expect(dockerState.running).toBe(false);
    dockerState.onLegacyStop = undefined;
    await rm(lateWrite);

    // 8c. A Host restart in the middle of a conversion leaves the container started with its
    // legacy service switched off. A read-only request reports that and never stops anything.
    const devTarget = {
      containerId: f.containerId,
      docker: "/usr/bin/docker",
      socket: "/var/run/docker.sock",
    };
    await disableLegacyAutostart({
      target: devTarget,
      run: dockerCommand,
      archiveIn: dockerArchiveIn,
      stateDir: f.stateDir,
    });
    expect(dockerState.conf).not.toBe(ORIGINAL_SUPERVISOR_CONF);
    dockerState.running = true;
    const interrupted = await lifecycle.transition({
      action: "inspect-migration",
      revision: lifecycle.status().revision,
    });
    expect(dockerState.running).toBe(true);
    expect(interrupted.interruptedConversion).toEqual({});
    // A second edit is refused while the first is not undone.
    await expect(
      disableLegacyAutostart({
        target: devTarget,
        run: dockerCommand,
        archiveIn: dockerArchiveIn,
        stateDir: f.stateDir,
      }),
    ).rejects.toThrow(/has not been undone yet/i);
    // Once the container is stopped, the next conversion restores the original before editing.
    // If the saved original is gone, conversion refuses and names the way out; inspect still works.
    dockerState.running = false;
    const savedOriginal = path.join(f.stateDir, "dev-conversion", "supervisord.conf.original");
    const originalBytes = readFileSync(savedOriginal);
    await rm(savedOriginal);
    await expect(convert()).rejects.toThrow(
      /saved original is missing.*keep the edited configuration/i,
    );
    const blocked = await lifecycle.transition({
      action: "inspect-migration",
      revision: lifecycle.status().revision,
    });
    expect(blocked.interruptedConversion?.restoreProblem).toMatch(/saved original is missing/i);
    writeFileSync(savedOriginal, originalBytes);

    // 8d. A config on a mount is refused before anything starts. The refused attempt first
    // restores the original, now that it can: asking to keep the edited config does not stop
    // that, because the choice only takes effect when a restore has failed.
    dockerState.mounts = ["/etc/personal-tailscale"];
    dockerCalls.length = 0;
    await expect(convert({ keepEditedSupervisorConfig: true })).rejects.toThrow(
      /supervisor config is on a mount/i,
    );
    expect(issued("container", "start")).toBe(false);
    expect(dockerState.conf).toBe(ORIGINAL_SUPERVISOR_CONF);
    expect(
      readdirSync(path.join(f.stateDir, "dev-conversion")).filter((name) => name.includes("kept")),
    ).toEqual([]);
    dockerState.mounts = [];

    // 8e. A config that is a symlink is never written through.
    dockerState.confType = "2";
    await expect(convert()).rejects.toThrow(/not a regular file/i);
    expect(issued("container", "start")).toBe(false);
    expect(dockerState.conf).toBe(ORIGINAL_SUPERVISOR_CONF);
    dockerState.confType = "0";

    // 8f. An unfinished conversion whose original cannot be put back, with a worker entry left
    // in the config. Without the owner's choice conversion is refused; with it the worker entry
    // is removed before anything starts and the saved original is kept under another name.
    await disableLegacyAutostart({
      target: devTarget,
      run: dockerCommand,
      archiveIn: dockerArchiveIn,
      stateDir: f.stateDir,
    });
    dockerState.conf += "\n# BEGIN VORTEO-WORKER\n[program:vorteo-worker]\n# END VORTEO-WORKER\n";
    writeFileSync(savedOriginal, "tampered");
    dockerCalls.length = 0;
    await expect(convert()).rejects.toThrow(/saved original changed.*keep the edited/i);
    expect(issued("container", "start")).toBe(false);

    // 9. Retry keeping the edited config: the Host starts the container, stops the legacy
    // service, verifies, installs and registers the worker, and the live doctor passes ->
    // cleanly converted, container running.
    const converted = await convert({ keepEditedSupervisorConfig: true });
    expect(
      readdirSync(path.join(f.stateDir, "dev-conversion")).filter((name) =>
        name.startsWith("supervisord.conf.original.kept-"),
      ),
    ).toHaveLength(1);
    expect(dockerState.running).toBe(true);
    // Afterwards the legacy service no longer starts by itself; other programs are untouched.
    expect(dockerState.conf).toBe(
      ORIGINAL_SUPERVISOR_CONF.replace(
        "[program:paseo]\ncommand=/bin/bash start\nautostart=true",
        "[program:paseo]\ncommand=/bin/bash start\nautostart=false",
      ),
    );
    expect(converted.state).toBe("converted");
    expect(converted.recoveryImageId).toBe(f.recoveryDigest);
    expect(converted.migration?.stage).toBe("converted");
    expect(converted.migration?.workerHealthVerified).toBe(true);
    expect(converted.migration?.nodeInstalledInContainer).toBe(true);
    expect(converted.migration?.nodeBootstrapCommand).toContain("--payload-dir");
    expect(converted.migration?.nodeBootstrapCommand).toContain(`--version ${pinnedVersion}`);
    expect(converted.migration?.nodeBootstrapCommand).toContain("--roots /workspace,/home/paseo");
    expect(readDevEnvironmentRecord(f.stateDir, f.installId)?.state).toBe("converted");
  });

  it("blocks destructive remove and convert on unavailable source, same-size/same-mtime edits, empty backup, corrupt receipt, or tampered host copy", async () => {
    const f = await setupLifecycleFixture();
    let containerPresent = true;
    let otherContainersRunning = true;
    const dockerCommand: DevDockerCommand = async (_engine, args) => {
      if (args[0] === "container" && args[1] === "ls") return containerPresent ? f.containerId : "";
      if (args[0] === "container" && args[1] === "inspect") {
        return JSON.stringify({
          Id: f.containerId,
          State: { Running: false },
          Config: { Labels: {} },
        });
      }
      if (args[0] === "container" && args[1] === "commit") return f.recoveryDigest;
      if (args[0] === "container" && args[1] === "rm") {
        containerPresent = false;
        return f.containerId;
      }
      if (args[0] === "info") return "Docker Desktop";
      if (args[0] === "ps") return otherContainersRunning ? "a".repeat(64) : "";
      return "";
    };

    const quitDocker = vi.fn().mockResolvedValue(undefined);
    const lifecycle = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand,
      quitDocker,
    });

    // Docker is never quit while the Dev container still exists.
    await expect(
      lifecycle.transition({
        action: "quit-docker",
        revision: lifecycle.status().revision,
        confirmQuitDocker: true,
      }),
    ).rejects.toThrow(/still needed until the legacy Dev container is removed/i);

    // 1. Nonempty readable Dev MUST refuse remove before migration
    await expect(
      lifecycle.transition({
        action: "remove",
        revision: lifecycle.status().revision,
        confirmRemoval: true,
      }),
    ).rejects.toThrow(/Verified Dev data migration and backup are required/i);
    expect(lifecycle.status().state).toBe("active");

    // 2. Migrate cleanly
    const migrated = await lifecycle.transition({
      action: "migrate-data",
      revision: lifecycle.status().revision,
    });
    const backupDir = migrated.migration!.backupDir!;
    const receiptPath = migrated.migration!.receiptPath!;

    // 3. Same-size + same-mtime content edit in Dev MUST invalidate digest for BOTH remove and convert!
    const devAgentPath = path.join(f.devPaseo, "agents", "conv-1.json");
    const origBytes = await readFile(devAgentPath, "utf8");
    const origStat = await stat(devAgentPath);
    const sameLengthEdited = origBytes.replace("App Thread", "Zpp Thread");
    expect(sameLengthEdited.length).toBe(origBytes.length);
    await writeFile(devAgentPath, sameLengthEdited);
    await utimes(devAgentPath, origStat.atime, origStat.mtime);
    await expect(
      lifecycle.transition({
        action: "remove",
        revision: lifecycle.status().revision,
        confirmRemoval: true,
      }),
    ).rejects.toThrow(/changed after migration/i);
    await expect(
      lifecycle.transition({
        action: "convert-to-node",
        revision: lifecycle.status().revision,
        confirmConvert: true,
        nodeProfile: "scoped-user",
      }),
    ).rejects.toThrow(/changed after migration/i);
    // Restore exact original bytes & mtime
    await writeFile(devAgentPath, origBytes);
    await utimes(devAgentPath, origStat.atime, origStat.mtime);

    // Apply Host startup import first so cutover reaches backup/receipt/direct-copy checks
    expect((await applyPendingDevRegistryImport(f.hostHome)).applied).toBe(true);

    // 4. Emptied backup directory (dir still exists!) MUST block remove & convert!
    const backupFile = path.join(backupDir, "paseo", "agents", "conv-1.json");
    const savedBackupBytes = await readFile(backupFile);
    await rm(backupFile);
    await expect(
      lifecycle.transition({
        action: "remove",
        revision: lifecycle.status().revision,
        confirmRemoval: true,
      }),
    ).rejects.toThrow(/Pre-migration backup is missing/i);
    await writeFile(backupFile, savedBackupBytes);

    // 5. Corrupt receipt JSON MUST block remove & convert!
    const savedReceipt = await readFile(receiptPath, "utf8");
    await writeFile(receiptPath, "{not-json");
    await expect(
      lifecycle.transition({
        action: "remove",
        revision: lifecycle.status().revision,
        confirmRemoval: true,
      }),
    ).rejects.toThrow(/receipt is corrupt/i);
    await writeFile(receiptPath, savedReceipt);

    // 6. Tampered direct Host upload file (not staged) MUST block remove!
    await mkdir(path.join(f.devPaseo, "uploads"), { recursive: true });
    await writeFile(path.join(f.devPaseo, "uploads", "blob.bin"), "original-blob");
    const withUpload = await lifecycle.transition({
      action: "migrate-data",
      revision: lifecycle.status().revision,
    });
    expect(withUpload.migration?.result?.uploadsMigrated).toBe(1);
    const hostUploadFile = path.join(f.hostHome, "uploads", "blob.bin");
    await writeFile(hostUploadFile, "tampered-blob");
    await expect(
      lifecycle.transition({
        action: "remove",
        revision: withUpload.revision,
        confirmRemoval: true,
      }),
    ).rejects.toThrow(/Migrated Host content mismatch/i);
    await writeFile(hostUploadFile, "original-blob");

    // 7. Unavailable source MUST block convert AND remove when containerHome is configured!
    const movedDevHome = path.join(f.root, "dev-home-moved");
    await rm(movedDevHome, { recursive: true, force: true });
    await import("node:fs/promises").then(({ rename }) => rename(f.devHome, movedDevHome));
    await expect(
      lifecycle.transition({
        action: "convert-to-node",
        revision: lifecycle.status().revision,
        confirmConvert: true,
        nodeProfile: "scoped-user",
      }),
    ).rejects.toThrow(/could not be located on this Host/i);
    await expect(
      lifecycle.transition({
        action: "remove",
        revision: lifecycle.status().revision,
        confirmRemoval: true,
      }),
    ).rejects.toThrow(/could not be located on this Host/i);
    await import("node:fs/promises").then(({ rename }) => rename(movedDevHome, f.devHome));

    // 8. With intact verified receipt + backup + Host copies, remove succeeds cleanly!
    const removed = await lifecycle.transition({
      action: "remove",
      revision: lifecycle.status().revision,
      confirmRemoval: true,
    });
    expect(removed.state).toBe("removed");
    expect(removed.recoveryImageId).toBe(f.recoveryDigest);

    // 9. After removal the Host quits Docker itself, but never under another running container.
    await expect(
      lifecycle.transition({
        action: "quit-docker",
        revision: lifecycle.status().revision,
        confirmQuitDocker: true,
      }),
    ).rejects.toThrow(/still running 1 other container/i);
    expect(quitDocker).not.toHaveBeenCalled();
    otherContainersRunning = false;
    await lifecycle.transition({
      action: "quit-docker",
      revision: lifecycle.status().revision,
      confirmQuitDocker: true,
    });
    expect(quitDocker).toHaveBeenCalledTimes(1);
  });

  it("skips Dev's own system runner record in the move and the digest, but not an owner record that only resembles one", async () => {
    const f = await setupLifecycleFixture();
    const dockerCommand: DevDockerCommand = async (_engine, args) => {
      if (args[0] === "container" && args[1] === "ls") return f.containerId;
      if (args[0] === "container" && args[1] === "inspect") {
        return JSON.stringify({ Id: f.containerId, State: { Running: false } });
      }
      return "";
    };
    // With a projects folder configured, a path under the Dev home's .paseo is refused, as it
    // was for the runner's record on a real Dev home.
    const hostProjects = path.join(f.root, "host-projects");
    await mkdir(hostProjects, { recursive: true });
    await writeFile(
      path.join(f.hostHome, "projects-folder.json"),
      JSON.stringify({ root: hostProjects }),
    );
    const runnerCwd = "/home/paseo/.paseo/system/runners/optimization-runner";
    const runnerDir = "home-paseo-.paseo-system-runners-optimization-runner";
    const record = async (dir: string, id: string, cwd: string, title: string) => {
      const file = path.join(f.devPaseo, "agents", dir, `${id}.json`);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(makeStoredAgent(id, cwd, title)));
      return file;
    };
    const runner = await record(runnerDir, "sys-runner", runnerCwd, "Mechanic");
    // Same storage directory name, but the working directory is not inside system/runners.
    const sameDirName = await record(
      runnerDir,
      "owner-same-dir",
      "/home/paseo/.paseo-system-runners-optimization-runner",
      "Owner A",
    );
    // The runner's working directory, stored somewhere a runner's record never is.
    await record("workspace-app", "owner-claims-runner-cwd", runnerCwd, "Owner B");

    const lifecycle = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand,
    });
    const inspect = async () =>
      (
        await lifecycle.transition({
          action: "inspect-migration",
          revision: lifecycle.status().revision,
        })
      ).migration!.inventory!;
    const first = await inspect();
    // conv-1 and the two owner records count; the runner's own record does not.
    expect(first.conversations).toBe(3);

    // The daemon rewriting its runner record does not move the digest.
    await writeFile(
      runner,
      JSON.stringify({ ...makeStoredAgent("sys-runner", runnerCwd, "Mechanic"), updatedAt: "x" }),
    );
    expect((await inspect()).sourceDigest).toBe(first.sourceDigest);
    // An owner record in the look-alike directory is still digested.
    await writeFile(
      sameDirName,
      JSON.stringify(
        makeStoredAgent(
          "owner-same-dir",
          "/home/paseo/.paseo-system-runners-optimization-runner",
          "Owner A renamed",
        ),
      ),
    );
    const afterOwnerEdit = await inspect();
    expect(afterOwnerEdit.sourceDigest).not.toBe(first.sourceDigest);

    const moved = await lifecycle.transition({
      action: "migrate-data",
      revision: lifecycle.status().revision,
    });
    const result = moved.migration!.result!;
    expect(result.systemEntriesSkipped).toBe(1);
    // Skipped, but kept in the backup like any other file.
    await expect(
      stat(path.join(moved.migration!.backupDir!, "paseo", "agents", runnerDir, "sys-runner.json")),
    ).resolves.toBeTruthy();
    expect(moved.migration!.sourceDigest).toBe(afterOwnerEdit.sourceDigest);
    const conflicts = (result.conflictPaths ?? []).join("\n");
    expect(conflicts).not.toContain("sys-runner");
    // Claiming the runner's working directory from another directory is still a conflict.
    expect(conflicts).toContain("owner-claims-runner-cwd");
  });

  it("reconciles a late Docker commit only with immutable evidence for this stopped container", async () => {
    const f = await setupLifecycleFixture();
    const id = f.containerId;
    const tag = "vorteo-dev-recovery:" + id;
    const image = f.recoveryDigest;
    const base = "sha256:" + "1".repeat(64);
    const layer = "sha256:" + "2".repeat(64);
    const diff = "sha256:" + "3".repeat(64);
    let present = true;
    let saves = 0;
    let evidence = "";
    let created = "";
    let changed = false;
    const dockerCommand: DevDockerCommand = async (_engine, args) => {
      const command = args.slice(0, 2).join(" ");
      if (command === "container ls") return present ? id : "";
      if (command === "container inspect") {
        if (args.some((s) => s.includes("FinishedAt")))
          return id + " " + base + " exited 2026-01-01T00:00:00Z";
        return JSON.stringify({ Id: id, State: { Running: false } });
      }
      if (command === "container commit") {
        saves++;
        created = new Date().toISOString();
        throw new Error("reply lost");
      }
      if (command === "image ls") return image;
      if (command === "image inspect")
        return args.at(-1) === base
          ? [base, created, layer].join(" ")
          : [image, created, changed ? diff : layer, diff].join(" ");
      if (args[0] === "events") return evidence;
      if (command === "container rm") {
        expect(args).toEqual(["container", "rm", id]);
        present = false;
        return id;
      }
      throw new Error(command);
    };
    const create = () =>
      createDevEnvironmentLifecycle({
        configFile: f.configFile,
        setupFile: f.setupFile,
        hostOsHome: f.hostOsHome,
        assertIdle: vi.fn().mockResolvedValue(undefined),
        activateConfig: vi.fn().mockResolvedValue(undefined),
        dockerCommand,
      });
    const service = create();
    await service.transition({ action: "migrate-data", revision: service.status().revision });
    await applyPendingDevRegistryImport(f.hostHome);
    expect(
      await service.transition({
        action: "remove",
        confirmRemoval: true,
        revision: service.status().revision,
      }),
    ).toMatchObject({ state: "removing" });
    const retry = () =>
      create().transition({ action: "retry", revision: create().status().revision });
    const ts = Date.now();
    const event = (kind: string, action: string, actor: string, name: string) =>
      [ts + "000000", kind, JSON.stringify(action), actor, JSON.stringify(name)].join("\t");
    const made = event("image", "create", image, image);
    const tagged = event("image", "tag", image, tag);
    const committed = event("container", "commit", id, "dev");
    const valid = [made, tagged, committed].join("\n");
    for (const invalid of [
      "",
      [made, tagged].join("\n"),
      [tagged, committed].join("\n"),
      [made, tagged.replace(image, base), committed].join("\n"),
      valid + "\n" + event("container", "start", id, "dev"),
    ]) {
      evidence = invalid;
      expect((await retry()).state).toBe("removing");
      expect(present).toBe(true);
    }
    evidence = valid;
    changed = true;
    expect((await retry()).state).toBe("removing");
    changed = false;
    expect(await retry()).toMatchObject({ state: "removed", recoveryImageId: image });
    expect(present).toBe(false);
    expect(saves).toBe(1);
  });
  it("moves again after the Host imported the first move, in the layout a real Dev home has", async () => {
    const f = await setupLifecycleFixture();
    let containerPresent = true;
    let failRemoval = false;
    const dockerCommand: DevDockerCommand = async (_engine, args) => {
      if (args[0] === "container" && args[1] === "ls") return containerPresent ? f.containerId : "";
      if (args[0] === "container" && args[1] === "inspect") {
        return JSON.stringify({ Id: f.containerId, State: { Running: false } });
      }
      if (args[0] === "container" && args[1] === "commit") return f.recoveryDigest;
      if (args[0] === "container" && args[1] === "rm") {
        if (failRemoval) throw new Error("docker refused the removal");
        containerPresent = false;
      }
      return "";
    };
    const hostProjects = path.join(f.root, "host-projects");
    await mkdir(hostProjects, { recursive: true });
    await writeFile(
      path.join(f.hostHome, "projects-folder.json"),
      JSON.stringify({ root: hostProjects }),
    );
    // A real Dev home stores each record under a directory named for its working directory.
    await rm(path.join(f.devPaseo, "agents", "conv-1.json"));
    const recordFile = path.join(f.devPaseo, "agents", "workspace-app", "conv-real.json");
    await mkdir(path.dirname(recordFile), { recursive: true });
    const stored = makeStoredAgent("conv-real", "/workspace/app", "Real Layout");
    await writeFile(recordFile, JSON.stringify(stored));

    const lifecycle = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand,
    });
    const move = () =>
      lifecycle.transition({ action: "migrate-data", revision: lifecycle.status().revision });
    await move();
    expect((await applyPendingDevRegistryImport(f.hostHome)).applied).toBe(true);

    // Dev runs again and its daemon rewrites the record it already handed over.
    await writeFile(
      recordFile,
      JSON.stringify({ ...stored, updatedAt: "2026-12-15T12:00:00.000Z" }),
    );
    const again = await move();
    await applyPendingDevRegistryImport(f.hostHome);
    expect(again.migration?.result?.conflictsCount ?? 0).toBe(0);
    // The owner is told which conversation kept the Host's older copy.
    expect(again.migration?.result?.keptFromHostConversations).toEqual([
      {
        path: "agents/workspace-app/conv-real.json",
        title: "Real Layout",
        devUpdatedAt: "2026-12-15T12:00:00.000Z",
        // The folder is the Host's, where the owner would resume Dev's newer session by hand.
        cwd: path.join(await realpath(hostProjects), "app"),
        devSha256: expect.any(String),
      },
    ]);

    // Another move finds nothing new, and the conversation is still waiting for the owner.
    const third = await move();
    await applyPendingDevRegistryImport(f.hostHome);
    expect(third.migration?.result?.keptFromHostConversations ?? []).toEqual([]);
    expect(third.migration?.keptFromHostPending?.map((item) => item.path)).toEqual([
      "agents/workspace-app/conv-real.json",
    ]);

    // The cutover waits for the owner's acknowledgement of that.
    await expect(
      lifecycle.transition({
        action: "remove",
        revision: lifecycle.status().revision,
        confirmRemoval: true,
      }),
    ).rejects.toThrow(/changed in Dev after the Host imported them/i);
    expect(containerPresent).toBe(true);
    // An acknowledgement of some other list is not one for this list.
    await expect(
      lifecycle.transition({
        action: "remove",
        revision: lifecycle.status().revision,
        confirmRemoval: true,
        acknowledgeKeptFromHost: ["agents/workspace-app/other.json"],
      }),
    ).rejects.toThrow(/changed since you confirmed/i);
    expect(containerPresent).toBe(true);
    // Removal fails after the owner agreed; the retry does not need the agreement again.
    failRemoval = true;
    const stuck = await lifecycle.transition({
      action: "remove",
      revision: lifecycle.status().revision,
      confirmRemoval: true,
      acknowledgeKeptFromHost: ["agents/workspace-app/conv-real.json"],
    });
    expect(stuck.state).toBe("removing");
    expect(containerPresent).toBe(true);
    failRemoval = false;
    const removed = await lifecycle.transition({
      action: "retry",
      revision: lifecycle.status().revision,
    });
    expect(removed.state).toBe("removed");
  });

  it("asks about a conversation left out while an earlier import was still pending, before any cutover", async () => {
    const f = await setupLifecycleFixture();
    let containerPresent = true;
    let failRemoval = false;
    const dockerCommand: DevDockerCommand = async (_engine, args) => {
      if (args[0] === "container" && args[1] === "ls") return containerPresent ? f.containerId : "";
      if (args[0] === "container" && args[1] === "inspect") {
        return JSON.stringify({ Id: f.containerId, State: { Running: false } });
      }
      if (args[0] === "container" && args[1] === "commit") return f.recoveryDigest;
      if (args[0] === "container" && args[1] === "rm") {
        if (failRemoval) throw new Error("docker refused the removal");
        containerPresent = false;
      }
      return "";
    };
    const hostProjects = path.join(f.root, "host-projects");
    await mkdir(hostProjects, { recursive: true });
    await writeFile(
      path.join(f.hostHome, "projects-folder.json"),
      JSON.stringify({ root: hostProjects }),
    );
    await rm(path.join(f.devPaseo, "agents", "conv-1.json"));
    const dir = path.join(f.devPaseo, "agents", "workspace-app");
    await mkdir(dir, { recursive: true });
    const x = makeStoredAgent("conv-x", "/workspace/app", "X");
    await writeFile(path.join(dir, "conv-x.json"), JSON.stringify(x));
    const lifecycle = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand,
    });
    const move = (extra: { excludeAllConflicts?: true } = {}) =>
      lifecycle.transition({
        action: "migrate-data",
        revision: lifecycle.status().revision,
        ...extra,
      });
    // The Host imports X.
    await move();
    expect((await applyPendingDevRegistryImport(f.hostHome)).applied).toBe(true);
    // Dev adds Y; that move's import stays pending while X changes in Dev.
    await writeFile(
      path.join(dir, "conv-y.json"),
      JSON.stringify(makeStoredAgent("conv-y", "/workspace/app", "Y")),
    );
    await move();
    await writeFile(
      path.join(dir, "conv-x.json"),
      JSON.stringify({ ...x, updatedAt: "2026-12-15T12:00:00.000Z" }),
    );
    const conflicted = await move();
    expect(conflicted.migration?.result?.conflictsCount).toBe(1);
    // The owner leaves the conflict out; the Host's X stays and Dev's is backup-only.
    await move({ excludeAllConflicts: true });
    await applyPendingDevRegistryImport(f.hostHome);
    await move();
    expect(lifecycle.status().migration?.keptFromHostPending?.map((item) => item.path)).toEqual([
      "agents/workspace-app/conv-x.json",
    ]);
    const remove = (acknowledgeKeptFromHost?: string[]) =>
      lifecycle.transition({
        action: "remove",
        revision: lifecycle.status().revision,
        confirmRemoval: true,
        ...(acknowledgeKeptFromHost ? { acknowledgeKeptFromHost } : {}),
      });
    await expect(remove()).rejects.toThrow(/changed in Dev after the Host imported them/i);
    expect(containerPresent).toBe(true);

    // Acknowledged, but the removal fails. Another move with Dev unchanged does not ask again;
    // once Dev's copy changes again, the earlier acknowledgement no longer covers it.
    failRemoval = true;
    expect((await remove(["agents/workspace-app/conv-x.json"])).state).toBe("removing");
    failRemoval = false;
    await move();
    expect(lifecycle.status().migration?.keptFromHostAcknowledged).toEqual([
      "agents/workspace-app/conv-x.json",
    ]);
    await writeFile(
      path.join(dir, "conv-x.json"),
      JSON.stringify({ ...x, updatedAt: "2026-12-15T13:00:00.000Z" }),
    );
    await move();
    const retry = (acknowledgeKeptFromHost?: string[]) =>
      lifecycle.transition({
        action: "retry",
        revision: lifecycle.status().revision,
        ...(acknowledgeKeptFromHost ? { acknowledgeKeptFromHost } : {}),
      });
    await expect(retry()).rejects.toThrow(/changed in Dev after the Host imported them/i);
    expect(containerPresent).toBe(true);
    expect((await retry(["agents/workspace-app/conv-x.json"])).state).toBe("removed");
  });

  it("switches off only the legacy service's autostart, by section, and refuses an ambiguous config", () => {
    // Another program's autostart is untouched, and a missing key is added to the right section.
    expect(
      disableLegacyAutostartInConf("[program:other]\nautostart=true\n[program:paseo]\ncommand=x\n"),
    ).toBe("[program:other]\nautostart=true\n[program:paseo]\nautostart=false\ncommand=x\n");
    expect(() =>
      disableLegacyAutostartInConf(
        "[program:paseo]\nautostart=true\n[program:paseo]\nautostart=true\n",
      ),
    ).toThrow(/more than once/i);
  });

  it("ends the legacy section at a header that carries an inline comment", () => {
    expect(
      disableLegacyAutostartInConf(
        "[program:paseo] ; legacy\nautostart=true\n[program:next] ; keep\nautostart=true\n",
      ),
    ).toBe("[program:paseo] ; legacy\nautostart=false\n[program:next] ; keep\nautostart=true\n");
  });

  it("keeps the revision when a move fails after the confirmed stop, so the wizard's next request is not refused as stale", async () => {
    const f = await setupLifecycleFixture();
    let containerRunning = true;
    const dockerCommand: DevDockerCommand = async (_engine, args) => {
      if (args[0] === "container" && args[1] === "ls") return f.containerId;
      if (args[0] === "container" && args[1] === "inspect") {
        return JSON.stringify({ Id: f.containerId, State: { Running: containerRunning } });
      }
      if (args[0] === "container" && args[1] === "stop") containerRunning = false;
      return "";
    };
    const lifecycle = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand,
      dirFdOptions: {
        timeoutMs: 250,
        helperScriptOverride: "import sys, time\nsys.stdin.readline()\ntime.sleep(30)\n",
      },
    });
    const revision = lifecycle.status().revision;
    await expect(
      lifecycle.transition({ action: "migrate-data", revision, confirmStopContainer: true }),
    ).rejects.toThrow(/timed out/i);
    expect(containerRunning).toBe(false);
    expect(lifecycle.status().revision).toBe(revision);
  });

  it("verifies the migration after a confirmed stop, so writes made while Dev shut down are not removed unmigrated", async () => {
    const f = await setupLifecycleFixture();
    let containerRunning = false;
    const removed: string[][] = [];
    const devAgentPath = path.join(f.devPaseo, "agents", "conv-1.json");
    const dockerCommand: DevDockerCommand = async (_engine, args) => {
      if (args[0] === "container" && args[1] === "ls") return f.containerId;
      if (args[0] === "container" && args[1] === "inspect") {
        return JSON.stringify({ Id: f.containerId, State: { Running: containerRunning } });
      }
      if (args[0] === "container" && args[1] === "stop") {
        // Dev writes one last change while it shuts down.
        const bytes = await readFile(devAgentPath, "utf8");
        await writeFile(devAgentPath, bytes.replace("App Thread", "Late Thread"));
        containerRunning = false;
      }
      if (args[0] === "container" && args[1] === "rm") removed.push(args);
      return "";
    };
    const lifecycle = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand,
    });
    await lifecycle.transition({ action: "migrate-data", revision: lifecycle.status().revision });
    // With the Host import applied, nothing but the post-stop check stands between this
    // request and removal: the same request succeeds when Dev writes nothing on the way down.
    expect((await applyPendingDevRegistryImport(f.hostHome)).applied).toBe(true);

    // The container is started again after the move, then removal is confirmed.
    containerRunning = true;
    await expect(
      lifecycle.transition({
        action: "remove",
        revision: lifecycle.status().revision,
        confirmRemoval: true,
        confirmStopContainer: true,
      }),
    ).rejects.toThrow(/changed after migration/i);
    expect(containerRunning).toBe(false);
    expect(removed).toEqual([]);
    expect(lifecycle.status().state).toBe("active");
  });

  it("discovers adopted Dev mounts via Docker inspect, reads projects-folder root, stages validated registry imports for Host startup, and tolerates stale pre-adoption admission paths when coordinator pins match", async () => {
    const root = await makeTempDir("vorteo-dev-adopted-");
    const stateDir = path.join(root, "state");
    const hostHome = path.join(root, "host-home");
    const hostOsHome = path.join(root, "host-os-home");
    const hostProjects = path.join(root, "dev-projects");
    const devHome = path.join(root, "legacy-paseo-experimental", "data", "home");
    const devPaseo = path.join(devHome, ".paseo");
    const configFile = path.join(root, "coordinator.json");
    const runnerFile = path.join(root, "coordinator-bootstrap-runner.json");
    const preAdoptionAdmission = path.join(root, "pre-adoption-admission.json");
    const installId = "00000000-0000-4000-8000-000000000101";
    const containerId = "c".repeat(64);
    const recoveryDigest = `sha256:${"d".repeat(64)}`;
    const nowIso = "2026-12-10T10:00:00.000Z";

    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    await chmod(stateDir, 0o700);
    await mkdir(path.join(devPaseo, "agents"), { recursive: true });
    await mkdir(path.join(devPaseo, "projects"), { recursive: true });
    await mkdir(path.join(hostHome, "projects"), { recursive: true });
    await mkdir(hostOsHome, { recursive: true });
    await mkdir(hostProjects, { recursive: true });
    await writeFile(path.join(devPaseo, "server-id"), "srv_dev\n");

    await writeFile(
      path.join(hostHome, "projects-folder.json"),
      JSON.stringify({ root: hostProjects }),
    );
    const initialHostProjects = [
      {
        projectId: "prj_host_sys",
        rootPath: root,
        kind: "non_git",
        displayName: "vorteo",
        projectKey: "system:srv_host",
        createdAt: nowIso,
        updatedAt: nowIso,
        archivedAt: null,
        systemProject: { kind: "vorteo-system" },
      },
      {
        projectId: "prj_host_mira",
        rootPath: path.join(hostProjects, "mira"),
        kind: "git",
        displayName: "mira",
        projectKey: "remote:github.com/terran-labs/mira",
        createdAt: nowIso,
        updatedAt: nowIso,
        archivedAt: null,
      },
    ];
    await writeFile(
      path.join(hostHome, "projects", "projects.json"),
      JSON.stringify(initialHostProjects),
    );
    await writeFile(
      path.join(devPaseo, "projects", "projects.json"),
      JSON.stringify([
        {
          projectId: "prj_dev_sys",
          rootPath: "/home/paseo/.paseo/system/vorteo",
          kind: "non_git",
          displayName: "vorteo",
          projectKey: "system:srv_dev",
          createdAt: nowIso,
          updatedAt: nowIso,
          archivedAt: null,
          systemProject: { kind: "vorteo-system" },
        },
        {
          projectId: "prj_dev_mira",
          rootPath: "/workspace/mira",
          kind: "git",
          displayName: "mira",
          projectKey: "remote:github.com/terran-labs/mira",
          createdAt: nowIso,
          updatedAt: nowIso,
          archivedAt: null,
        },
        {
          projectId: "prj_dev_extra",
          rootPath: "/workspace/extra-app",
          kind: "git",
          displayName: "extra-app",
          projectKey: "remote:github.com/terran-labs/extra-app",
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
          workspaceId: "wks_host_1",
          projectId: "prj_host_mira",
          cwd: path.join(hostProjects, "mira"),
          kind: "local_checkout",
          displayName: "mira",
          worktreeRoot: null,
          mainRepoRoot: null,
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
          workspaceId: "wks_dev_sys",
          projectId: "prj_dev_sys",
          cwd: "/home/paseo/.paseo/system/vorteo",
          kind: "directory",
          displayName: "vorteo",
          worktreeRoot: null,
          mainRepoRoot: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          archivedAt: null,
          systemMembership: { role: "optimization-runner" },
        },
        {
          workspaceId: "wks_dev_mira",
          projectId: "prj_dev_mira",
          cwd: "/workspace/mira/branch-a",
          kind: "directory",
          displayName: "branch-a",
          worktreeRoot: null,
          mainRepoRoot: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          archivedAt: null,
        },
      ]),
    );
    await writeFile(
      path.join(hostHome, "projects", "workspace-labels.json"),
      JSON.stringify([{ name: "Factory", color: "sky" }]),
    );
    await writeFile(
      path.join(devPaseo, "projects", "workspace-labels.json"),
      JSON.stringify([
        { name: "Factory", color: "sky" },
        { name: "Migration", color: "amber" },
      ]),
    );
    await writeFile(
      path.join(devPaseo, "agents", "adopted-1.json"),
      JSON.stringify(makeStoredAgent("adopted-1", "/workspace/extra-app", "Adopted Thread")),
    );

    await writeFile(
      configFile,
      JSON.stringify({
        public: {
          version: 1,
          installationId: installId,
          origin: "https://example.test",
          environments: [
            { kind: "host", serverId: "srv_host", endpoint: "localhost:1", useTls: false },
            { kind: "container", serverId: "srv_dev", endpoint: "localhost:2", useTls: false },
          ],
        },
        webDistDir: "/fixture/web",
        stateDir,
        listenPort: 4000,
        ownerPasswordHash: "$2-fixture",
        hostAgentTokenHash: "a".repeat(64),
        containerAgentTokenHash: "b".repeat(64),
        host: {
          endpoint: "127.0.0.1:6767",
          password: "host-secret",
          launchdService: "gui/501/local.vorteo.fixture.host",
        },
        container: {
          endpoint: "127.0.0.1:6768",
          password: "dev-secret",
          engineRestart: {
            docker: "/usr/bin/docker",
            socket: "/var/run/docker.sock",
            containers: {
              dev: containerId,
              gatewayTailscale: "e".repeat(64),
              gatewayCaddy: "f".repeat(64),
            },
            factoryVerify: {
              script: "/fixture/verify.sh",
              sha256: "0".repeat(64),
              lockInode: 1,
              ownerMode: "paused",
            },
            deadlineSeconds: 300,
          },
        },
        deployment: {
          installRoot: root,
          sourceDirectory: path.join(root, "source"),
          hostHome,
        },
      }),
      { mode: 0o600 },
    );
    await writeFile(
      preAdoptionAdmission,
      JSON.stringify({
        configurationFile: path.join(root, "task-artifacts", "candidate-coordinator.json"),
        docker: "/usr/bin/docker",
        socket: "/var/run/docker.sock",
        containerId,
      }),
      { mode: 0o600 },
    );
    await writeFile(
      runnerFile,
      JSON.stringify({ daemonId: "srv_host", admissionSetupFile: preAdoptionAdmission }),
      { mode: 0o600 },
    );

    let containerPresent = true;
    const dockerCommand: DevDockerCommand = async (_engine, args) => {
      if (args[0] === "container" && args[1] === "ls") return containerPresent ? containerId : "";
      if (args[0] === "container" && args[1] === "inspect") {
        if (args[3] === "{{json .Mounts}}") {
          return JSON.stringify([
            { Type: "bind", Source: `/host_mnt${devHome}`, Destination: "/home/paseo" },
          ]);
        }
        return JSON.stringify({
          Id: containerId,
          State: { Running: false },
          Config: { Labels: {} },
        });
      }
      if (args[0] === "container" && args[1] === "commit") return recoveryDigest;
      if (args[0] === "container" && args[1] === "rm") {
        containerPresent = false;
        return containerId;
      }
      return "";
    };

    const lifecycle = createDevEnvironmentLifecycle({
      configFile,
      hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand,
    });

    const inspected = await lifecycle.transition({
      action: "inspect-migration",
      revision: lifecycle.status().revision,
    });
    const inv = inspected.migration!.inventory!;
    expect(inv.sourceKind).toBe("bind-mount");
    expect(inv.conversations).toBe(1);
    expect(inv.projects).toBe(3);

    const migrated = await lifecycle.transition({
      action: "migrate-data",
      revision: inspected.revision,
    });
    const res = migrated.migration!.result!;
    expect(res.conflictsCount).toBe(0);
    expect(res.conversationsMigrated).toBe(1);
    expect(res.projectsMigrated).toBe(1);
    expect(res.workspacesMigrated).toBe(1);
    expect(res.labelsMigrated).toBe(1);
    expect(res.registryImportPending).toBe(true);
    expect(res.projectsMatchedExisting).toBe(1);
    expect(res.systemEntriesSkipped).toBe(2);
    expect(res.labelsSkippedExisting).toBe(1);

    // Live Host projects.json MUST NOT be overwritten while Host is running; Host pre-merge backup exists
    const liveProjectsBeforeRestart = JSON.parse(
      await readFile(path.join(hostHome, "projects", "projects.json"), "utf8"),
    ) as Array<{ projectId: string }>;
    expect(liveProjectsBeforeRestart.map((p) => p.projectId)).toEqual([
      "prj_host_sys",
      "prj_host_mira",
    ]);
    const hostPreMergeBackup = await readFile(
      path.join(
        migrated.migration!.backupDir!,
        "host-pre-merge",
        "paseo",
        "projects",
        "projects.json",
      ),
      "utf8",
    );
    expect(JSON.parse(hostPreMergeBackup)).toEqual(initialHostProjects);

    // Cutover MUST block until Host restarts and consumes the staged import file
    await expect(
      lifecycle.transition({
        action: "remove",
        revision: migrated.revision,
        confirmRemoval: true,
      }),
    ).rejects.toThrow(/Restart the Host daemon through Installation controls/i);

    // Simulate tracked Host restart startup hook consuming dev-migration-import.json
    const applied = await applyPendingDevRegistryImport(hostHome);
    expect(applied).toMatchObject({
      applied: true,
      projectsAdded: 1,
      workspacesAdded: 1,
      labelsAdded: 1,
      conversationsAdded: 1,
    });
    await expect(
      stat(path.join(hostHome, "projects", DEV_REGISTRY_IMPORT_FILENAME)),
    ).rejects.toThrow();
    await expect(
      stat(path.join(hostHome, "projects", DEV_REGISTRY_IMPORT_RECEIPT_FILENAME)),
    ).resolves.toBeDefined();

    // Live status MUST clear the stale "Restart the Host daemon" notice once consumed!
    expect((await lifecycle.liveStatus()).migration?.result?.registryImportPending).toBe(false);

    // Load startup import output through real FileBackedProjectRegistry & FileBackedWorkspaceRegistry
    const silentLogger = createSilentLogger();
    const hostProjectRegistry = new FileBackedProjectRegistry(
      path.join(hostHome, "projects", "projects.json"),
      silentLogger,
    );
    const hostWorkspaceRegistry = new FileBackedWorkspaceRegistry(
      path.join(hostHome, "projects", "workspaces.json"),
      silentLogger,
    );
    const loadedProjects = await hostProjectRegistry.list();
    expect(loadedProjects.map((p) => p.projectId)).toEqual([
      "prj_host_sys",
      "prj_host_mira",
      "prj_dev_extra",
    ]);
    expect(loadedProjects[2]!.rootPath).toBe(path.join(hostProjects, "extra-app"));

    const loadedWorkspaces = await hostWorkspaceRegistry.list();
    expect(loadedWorkspaces).toHaveLength(2);
    expect(loadedWorkspaces[1]).toMatchObject({
      workspaceId: "wks_dev_mira",
      projectId: "prj_host_mira",
      cwd: path.join(hostProjects, "mira", "branch-a"),
    });

    const mergedLabels = JSON.parse(
      await readFile(path.join(hostHome, "projects", "workspace-labels.json"), "utf8"),
    ) as Array<{ name: string }>;
    expect(mergedLabels.map((l) => l.name)).toEqual(["Factory", "Migration"]);

    // Subsequent Host mutations — including deleting an imported workspace AND mutating/moving a
    // migrated agent via real AgentStorage — MUST NOT trap cutover!
    await hostWorkspaceRegistry.remove("wks_dev_mira");
    await mutateAgentViaStorage({
      hostHome,
      agentId: "adopted-1",
      expectedCwd: path.join(hostProjects, "extra-app"),
      nextTitle: "Renamed After Host Restart",
      nextCwd: path.join(hostProjects, "extra-app-renamed"),
    });
    await expect(stat(path.join(hostHome, "agents", "adopted-1.json"))).rejects.toThrow();

    // Cutover removal succeeds cleanly via applied receipt + Host agent ID presence!
    const removed = await lifecycle.transition({
      action: "remove",
      revision: lifecycle.status().revision,
      confirmRemoval: true,
    });
    expect(removed.state).toBe("removed");
    expect(removed.recoveryImageId).toBe(recoveryDigest);
  });

  it("rejects invalid Dev registry records as conflicts while backing up and preserving Host registries intact", async () => {
    const f = await setupLifecycleFixture();
    const nowIso = "2026-12-10T10:00:00.000Z";
    const hostProjectsPath = path.join(f.hostHome, "projects", "projects.json");
    const initialHostJson = JSON.stringify([
      {
        projectId: "prj_host_keep",
        rootPath: f.root,
        kind: "git",
        displayName: "keep",
        createdAt: nowIso,
        updatedAt: nowIso,
        archivedAt: null,
      },
    ]);
    await mkdir(path.join(f.hostHome, "projects"), { recursive: true });
    await mkdir(path.join(f.devPaseo, "projects"), { recursive: true });
    await writeFile(hostProjectsPath, initialHostJson);
    // Invalid Dev project record (missing kind, displayName, timestamps, archivedAt)
    await writeFile(
      path.join(f.devPaseo, "projects", "projects.json"),
      JSON.stringify([{ projectId: "prj_broken_legacy", rootPath: "/workspace/broken" }]),
    );

    const lifecycle = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand: vi.fn(async () => ""),
    });

    const migrated = await lifecycle.transition({
      action: "migrate-data",
      revision: lifecycle.status().revision,
    });
    expect(migrated.migration?.result?.conflictsCount).toBe(1);
    expect(migrated.migration?.result?.conflictPaths).toContain(
      "projects/projects.json[0]: invalid project record",
    );
    // Host file stays completely untouched and backed up; no staged import file written
    expect(await readFile(hostProjectsPath, "utf8")).toBe(initialHostJson);
    const backedUpHost = await readFile(
      path.join(
        migrated.migration!.backupDir!,
        "host-pre-merge",
        "paseo",
        "projects",
        "projects.json",
      ),
      "utf8",
    );
    expect(backedUpHost).toBe(initialHostJson);
    await expect(
      stat(path.join(f.hostHome, "projects", DEV_REGISTRY_IMPORT_FILENAME)),
    ).rejects.toThrow();

    await expect(
      lifecycle.transition({
        action: "remove",
        revision: migrated.revision,
        confirmRemoval: true,
      }),
    ).rejects.toThrow(/conflict\(s\)/i);
  });

  it("refuses replacement containers on old-pin-present, mount-mismatch, server-id-mismatch, one-off label, or resume/convert, and re-verifies Dev digest on retry", async () => {
    const f = await setupLifecycleFixture();
    const containerDir = path.join(f.root, "container");
    const otherMount = path.join(f.root, "other-mount");
    const recreatedId = "9".repeat(64);
    await mkdir(containerDir, { recursive: true });
    await mkdir(otherMount, { recursive: true });
    await writeFile(path.join(f.devPaseo, "server-id"), "srv_dev\n");

    const rawConfig = JSON.parse(await readFile(f.configFile, "utf8")) as {
      deployment: Record<string, string>;
    };
    rawConfig.deployment.containerDirectory = containerDir;
    await writeFile(f.configFile, JSON.stringify(rawConfig), { mode: 0o600 });

    const cases = [
      {
        name: "old pin still exists",
        oldExists: true,
        mount: f.devHome,
        serverId: "srv_dev",
        oneoff: "False",
      },
      {
        name: "mount source differs",
        oldExists: false,
        mount: otherMount,
        serverId: "srv_dev",
        oneoff: "False",
      },
      {
        name: "server-id mismatches",
        oldExists: false,
        mount: f.devHome,
        serverId: "srv_wrong",
        oneoff: "False",
      },
      {
        name: "compose one-off container",
        oldExists: false,
        mount: f.devHome,
        serverId: "srv_dev",
        oneoff: "True",
      },
    ];

    for (const tc of cases) {
      // First run a clean migration with the original stopped container, then swap in the bad replacement for remove().
      await writeFile(path.join(f.devPaseo, "server-id"), "srv_dev\n");
      const origDocker: DevDockerCommand = async (_engine, args) => {
        if (args[0] === "container" && args[1] === "ls") return f.containerId;
        if (args[0] === "container" && args[1] === "inspect") {
          return JSON.stringify({ Id: f.containerId, State: { Running: false } });
        }
        return "";
      };
      const setupLc = createDevEnvironmentLifecycle({
        configFile: f.configFile,
        setupFile: f.setupFile,
        hostOsHome: f.hostOsHome,
        assertIdle: vi.fn().mockResolvedValue(undefined),
        activateConfig: vi.fn().mockResolvedValue(undefined),
        dockerCommand: origDocker,
      });
      await setupLc.transition({ action: "migrate-data", revision: setupLc.status().revision });
      await applyPendingDevRegistryImport(f.hostHome);

      await writeFile(path.join(f.devPaseo, "server-id"), `${tc.serverId}\n`);
      const dockerCommand: DevDockerCommand = async (_engine, args) => {
        if (args[0] === "container" && args[1] === "ls") {
          const idFilter = args.find((a) => a.startsWith("id="));
          if (idFilter) {
            const wanted = idFilter.slice(3);
            if (wanted === f.containerId) return tc.oldExists ? f.containerId : "";
            return wanted === recreatedId ? recreatedId : "";
          }
          return recreatedId;
        }
        if (args[0] === "container" && args[1] === "inspect") {
          if (args[3]?.includes("Mounts")) {
            return JSON.stringify({
              Id: recreatedId,
              Labels: {
                "com.docker.compose.service": "paseo",
                "com.docker.compose.project.working_dir": containerDir,
                "com.docker.compose.oneoff": tc.oneoff,
              },
              Mounts: [{ Type: "bind", Source: tc.mount, Destination: "/home/paseo" }],
            });
          }
          return JSON.stringify({ Id: recreatedId, State: { Running: false } });
        }
        return "";
      };

      const lc = createDevEnvironmentLifecycle({
        configFile: f.configFile,
        setupFile: f.setupFile,
        hostOsHome: f.hostOsHome,
        assertIdle: vi.fn().mockResolvedValue(undefined),
        activateConfig: vi.fn().mockResolvedValue(undefined),
        dockerCommand,
      });
      const pending = await lc.transition({
        action: "remove",
        revision: lc.status().revision,
        confirmRemoval: true,
      });
      expect(pending.state, tc.name).toBe("removing");
      expect(pending.detail, tc.name).toMatch(/replacement/i);
      // Reset record state back to active for next case
      await rm(path.join(f.stateDir, "dev-environment.json"), { force: true });
    }

    // Restore valid server-id and test retry after failed removal refuses when Dev data changed
    await writeFile(path.join(f.devPaseo, "server-id"), "srv_dev\n");
    let running = true;
    let presentId = recreatedId;
    const retryDocker: DevDockerCommand = async (_engine, args) => {
      if (args[0] === "container" && args[1] === "ls") {
        const idFilter = args.find((a) => a.startsWith("id="));
        if (idFilter) return idFilter.slice(3) === presentId ? presentId : "";
        return presentId;
      }
      if (args[0] === "container" && args[1] === "inspect") {
        if (args[3]?.includes("Mounts")) {
          return JSON.stringify({
            Id: presentId,
            Labels: {
              "com.docker.compose.service": "paseo",
              "com.docker.compose.project.working_dir": containerDir,
              "com.docker.compose.oneoff": "False",
            },
            Mounts: [{ Type: "bind", Source: f.devHome, Destination: "/home/paseo" }],
          });
        }
        return JSON.stringify({ Id: presentId, State: { Running: running } });
      }
      if (args[0] === "container" && args[1] === "commit") return f.recoveryDigest;
      if (args[0] === "container" && args[1] === "rm") {
        presentId = "";
        return recreatedId;
      }
      return "";
    };

    const lifecycle = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand: retryDocker,
    });

    // Migrate cleanly while stopped (conv-1 already applied in loop above, so rerun skips cleanly),
    // then start container and verify convert-to-node refuses replacement container
    running = false;
    const migrated = await lifecycle.transition({
      action: "migrate-data",
      revision: lifecycle.status().revision,
    });
    await applyPendingDevRegistryImport(f.hostHome);
    running = true;
    await expect(
      lifecycle.transition({
        action: "convert-to-node",
        revision: migrated.revision,
        confirmConvert: true,
        nodeProfile: "scoped-user",
      }),
    ).rejects.toThrow(/replacement/i);

    // Start remove while container is running (no withIdleContainer -> pauses in "removing")
    const paused = await lifecycle.transition({
      action: "remove",
      revision: lifecycle.status().revision,
      confirmRemoval: true,
    });
    expect(paused.state).toBe("removing");

    // Mutate Dev data while removal is paused, then stop container and retry -> MUST REFUSE!
    await writeFile(
      path.join(f.devPaseo, "agents", "conv-2.json"),
      JSON.stringify(makeStoredAgent("conv-2", "/workspace/new", "New Thread")),
    );
    running = false;
    await expect(
      lifecycle.transition({
        action: "retry",
        revision: paused.revision,
      }),
    ).rejects.toThrow(/changed after migration/i);
    expect(presentId).toBe(recreatedId);

    // Re-migrate the new thread, apply Host startup import, then simulate a SECOND Compose recreation -> succeeds!
    const remigrated = await lifecycle.transition({
      action: "migrate-data",
      revision: lifecycle.status().revision,
    });
    expect((await applyPendingDevRegistryImport(f.hostHome)).applied).toBe(true);
    const secondRecreatedId = "8".repeat(64);
    presentId = secondRecreatedId;
    const completed = await lifecycle.transition({
      action: "retry",
      revision: remigrated.revision,
    });
    expect(completed.state).toBe("removed");
    expect(completed.recoveryImageId).toBe(f.recoveryDigest);
  }, 15_000);

  it("blocks guest-planted projects/ import or transaction files, quarantines corrupt startup imports, re-keys Dev project keys, and keeps active Dev projects out of archived Host projects", async () => {
    const f = await setupLifecycleFixture();
    const nowIso = "2026-12-10T10:00:00.000Z";
    const hostProjects = path.join(f.root, "host-projects");
    await mkdir(hostProjects, { recursive: true });
    await mkdir(path.join(f.hostHome, "projects"), { recursive: true });
    await mkdir(path.join(f.devPaseo, "projects"), { recursive: true });
    await writeFile(
      path.join(f.hostHome, "projects-folder.json"),
      JSON.stringify({ root: hostProjects }),
    );

    // Guest-planted untrusted files in Dev projects/ MUST NEVER reach Host!
    const evilBackupDir = path.join(f.root, "evil-arbitrary-dir");
    await writeFile(
      path.join(f.devPaseo, "projects", DEV_REGISTRY_IMPORT_FILENAME),
      JSON.stringify({
        version: 1,
        importId: "00000000-0000-4000-8000-000000000999",
        sourceDigest: "spoofed",
        backupDir: evilBackupDir,
        projects: [],
        workspaces: [],
        labels: [{ name: "Injected", color: "rose" }],
      }),
    );
    await writeFile(
      path.join(f.devPaseo, "projects", "workspace-labels.transaction.json"),
      JSON.stringify({ phase: "prepared", beforeLabels: [] }),
    );

    // Host has an ARCHIVED project at demo; Dev has an ACTIVE project at /workspace/demo with host:srv_dev key
    await writeFile(
      path.join(f.hostHome, "projects", "projects.json"),
      JSON.stringify([
        {
          projectId: "prj_host_archived",
          rootPath: path.join(hostProjects, "demo"),
          kind: "non_git",
          displayName: "demo",
          projectKey: `host:srv_host:${path.join(hostProjects, "demo")}`,
          createdAt: nowIso,
          updatedAt: nowIso,
          archivedAt: nowIso,
        },
      ]),
    );
    await writeFile(
      path.join(f.hostHome, "projects", "workspaces.json"),
      JSON.stringify([
        {
          workspaceId: "wks_host_dup_cwd",
          projectId: "prj_host_archived",
          cwd: path.join(hostProjects, "demo"),
          kind: "directory",
          displayName: "demo",
          worktreeRoot: null,
          mainRepoRoot: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          archivedAt: null,
        },
      ]),
    );
    await writeFile(
      path.join(f.devPaseo, "projects", "projects.json"),
      JSON.stringify([
        {
          projectId: "prj_dev_active",
          rootPath: "/workspace/demo",
          kind: "non_git",
          displayName: "demo",
          projectKey: "host:srv_dev:/workspace/demo",
          createdAt: nowIso,
          updatedAt: nowIso,
          archivedAt: null,
        },
      ]),
    );
    await writeFile(
      path.join(f.devPaseo, "projects", "workspaces.json"),
      JSON.stringify([
        {
          workspaceId: "wks_dev_demo",
          projectId: "prj_dev_active",
          projectMembership: { key: "host:srv_dev:/workspace/demo", name: "demo" },
          cwd: "/workspace/demo",
          kind: "directory",
          displayName: "demo",
          title: "File the quarterly return",
          worktreeRoot: null,
          mainRepoRoot: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          archivedAt: null,
        },
        // A second task workspace in the SAME folder: a project holds many of these, so neither
        // the Host workspace above nor its sibling may swallow it.
        {
          workspaceId: "wks_dev_demo_2",
          projectId: "prj_dev_active",
          projectMembership: { key: "host:srv_dev:/workspace/demo", name: "demo" },
          cwd: "/workspace/demo",
          kind: "directory",
          displayName: "demo",
          title: "Chase the missing receipts",
          worktreeRoot: null,
          mainRepoRoot: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          archivedAt: null,
        },
      ]),
    );
    // Also seed conversations in each same-folder Dev workspace so we verify they keep their own
    // workspaceIds rather than being remapped into wks_host_dup_cwd or into each other.
    await writeFile(
      path.join(f.devPaseo, "agents", "conv-ws-1.json"),
      JSON.stringify({
        ...makeStoredAgent("conv-ws-1", "/workspace/demo", "Quarterly Return Thread"),
        workspaceId: "wks_dev_demo",
      }),
    );
    await writeFile(
      path.join(f.devPaseo, "agents", "conv-ws-2.json"),
      JSON.stringify({
        ...makeStoredAgent("conv-ws-2", "/workspace/demo", "Missing Receipts Thread"),
        workspaceId: "wks_dev_demo_2",
      }),
    );
    // Also place a corrupt Dev agent JSON to verify it is recorded as a conflict, not an uncaught throw
    await writeFile(path.join(f.devPaseo, "agents", "broken-agent.json"), "{not-valid-json");

    const lifecycle = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand: vi.fn(async () => ""),
    });

    const inspected = await lifecycle.transition({
      action: "inspect-migration",
      revision: lifecycle.status().revision,
    });
    // Both guest-planted files in projects/ MUST be skipped as non-inert
    const inv = inspected.migration!.inventory!;
    expect(inv.nonInertSkipped).toBeGreaterThanOrEqual(2);
    expect(inv.projects).toBe(2);

    const withCorrupt = await lifecycle.transition({
      action: "migrate-data",
      revision: inspected.revision,
    });
    const corruptRes = withCorrupt.migration!.result!;
    expect(corruptRes.conflictsCount).toBe(1);
    expect(corruptRes.conflictPaths).toContain(
      "agents/broken-agent.json: invalid agent record JSON or schema",
    );
    // Neither guest-planted file reached Host!
    await expect(
      stat(path.join(f.hostHome, "projects", DEV_REGISTRY_IMPORT_FILENAME)),
    ).rejects.toThrow();
    await expect(
      stat(path.join(f.hostHome, "projects", "workspace-labels.transaction.json")),
    ).rejects.toThrow();
    await expect(stat(evilBackupDir)).rejects.toThrow();

    // Remove the corrupt agent and migrate cleanly
    await rm(path.join(f.devPaseo, "agents", "broken-agent.json"));
    const clean = await lifecycle.transition({
      action: "migrate-data",
      revision: withCorrupt.revision,
    });
    const cleanRes = clean.migration!.result!;
    expect(cleanRes.conflictsCount).toBe(0);
    expect(cleanRes.projectsMigrated).toBe(1);
    expect(cleanRes.workspacesMigrated).toBe(2);
    // A Dev workspace sharing a Host workspace's folder is still its own workspace.
    expect(cleanRes.workspacesMatchedExisting).toBe(0);
    expect(cleanRes.workspacesSkippedExisting).toBe(0);
    expect(cleanRes.registryImportPending).toBe(true);

    // Host-only gate MUST skip startup import when running inside a Dev container (PASEO_NETWORK_MODE)
    // and write a failed receipt so cutover surfaces the refusal instead of looping forever (S7).
    const prevNetworkMode = process.env.PASEO_NETWORK_MODE;
    process.env.PASEO_NETWORK_MODE = "bridge";
    try {
      const skippedInDev = await applyPendingDevRegistryImportOnHostStartup(f.hostHome);
      expect(skippedInDev.applied).toBe(false);
      expect(skippedInDev.error).toMatch(/not a Host daemon/i);
      const refusedStatus = await lifecycle.liveStatus();
      expect(refusedStatus.migration?.result?.registryImportError).toMatch(/not a Host daemon/i);
    } finally {
      if (prevNetworkMode === undefined) delete process.env.PASEO_NETWORK_MODE;
      else process.env.PASEO_NETWORK_MODE = prevNetworkMode;
    }

    // Apply on Host startup and verify active Dev project was NOT folded into archived Host project,
    // the same-cwd Dev workspace was imported as its own workspace rather than folded into the
    // existing Host one, and host:srv_dev: keys were re-keyed.
    const applied = await applyPendingDevRegistryImportOnHostStartup(f.hostHome);
    expect(applied).toMatchObject({
      applied: true,
      projectsAdded: 1,
      workspacesAdded: 2,
      labelsAdded: 0,
      conversationsAdded: 3,
    });
    await expect(stat(evilBackupDir)).rejects.toThrow();

    const silentLogger = createSilentLogger();
    const projects = await new FileBackedProjectRegistry(
      path.join(f.hostHome, "projects", "projects.json"),
      silentLogger,
    ).list();
    const addedProject = projects.find((p) => p.projectId === "prj_dev_active")!;
    expect(addedProject).toBeDefined();
    expect(addedProject.archivedAt).toBeNull();
    expect(addedProject.projectKey).toBe(`host:srv_host:${path.join(hostProjects, "demo")}`);
    expect(addedProject.previousProjectKeys).toContain("host:srv_dev:/workspace/demo");

    const workspaces = await new FileBackedWorkspaceRegistry(
      path.join(f.hostHome, "projects", "workspaces.json"),
      silentLogger,
    ).list();
    // Every Dev workspace keeps its own identity and title; none is folded away by folder.
    expect(workspaces.map((w) => w.workspaceId)).toEqual([
      "wks_host_dup_cwd",
      "wks_dev_demo",
      "wks_dev_demo_2",
    ]);
    expect(workspaces.map((w) => w.title)).toEqual([
      null,
      "File the quarterly return",
      "Chase the missing receipts",
    ]);

    // Conversations in same-folder Dev workspaces keep their own workspaceIds rather than being
    // remapped into wks_host_dup_cwd or into a sibling workspace.
    const hostAgents = new AgentStorage(path.join(f.hostHome, "agents"), silentLogger);
    expect((await hostAgents.get("conv-ws-1"))?.workspaceId).toBe("wks_dev_demo");
    expect((await hostAgents.get("conv-ws-2"))?.workspaceId).toBe("wks_dev_demo_2");

    // Rerunning migrate-data after Host renamed/moved conv-1 via AgentStorage MUST produce 0 conflicts
    // and NOT create a stale duplicate file at agents/conv-1.json!
    await mutateAgentViaStorage({
      hostHome: f.hostHome,
      agentId: "conv-1",
      nextTitle: "Edited on Host",
      nextCwd: path.join(hostProjects, "moved-app"),
    });
    await expect(stat(path.join(f.hostHome, "agents", "conv-1.json"))).rejects.toThrow();

    const rerun = await lifecycle.transition({
      action: "migrate-data",
      revision: lifecycle.status().revision,
    });
    const rerunRes = rerun.migration!.result!;
    expect(rerunRes.conflictsCount).toBe(0);
    expect(rerunRes.conversationsMigrated).toBe(0);
    expect(rerunRes.workspacesMigrated ?? 0).toBe(0);
    expect(rerunRes.workspacesMatchedExisting).toBe(0);
    expect(rerunRes.registryImportPending).toBe(false);
    await expect(stat(path.join(f.hostHome, "agents", "conv-1.json"))).rejects.toThrow();

    // Corrupt staged import file MUST fail open (never throw), quarantine the file, and surface error
    await writeFile(
      path.join(f.hostHome, "projects", DEV_REGISTRY_IMPORT_FILENAME),
      "{corrupt-import",
    );
    const failedImport = await applyPendingDevRegistryImport(f.hostHome);
    expect(failedImport.applied).toBe(false);
    expect(failedImport.error).toBeDefined();
    await expect(
      stat(path.join(f.hostHome, "projects", DEV_REGISTRY_IMPORT_FILENAME)),
    ).rejects.toThrow();
    const failedReceipt = JSON.parse(
      await readFile(
        path.join(f.hostHome, "projects", DEV_REGISTRY_IMPORT_RECEIPT_FILENAME),
        "utf8",
      ),
    ) as { status: string; quarantinedFile?: string };
    expect(failedReceipt.status).toBe("failed");
    expect(failedReceipt.quarantinedFile).toMatch(/^dev-migration-import\.rejected-/);
  });

  it("restricts confirmWithoutDataMigration strictly to positively absent containers or containers with no bind mount, failing closed on missing configured containerHome or inspect errors", async () => {
    const f = await setupLifecycleFixture();
    await rm(f.devHome, { recursive: true, force: true });
    const dockerBase: DevDockerCommand = async (_engine, args) => {
      if (args[0] === "container" && args[1] === "ls") return f.containerId;
      if (args[0] === "container" && args[1] === "inspect") {
        return JSON.stringify({ Id: f.containerId, State: { Running: false } });
      }
      return "";
    };

    // 1. Configured containerHome missing on disk -> unavailableReason is undefined AND flag is REFUSED!
    const configuredLc = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand: dockerBase,
    });
    const missingConfigured = await configuredLc.transition({
      action: "inspect-migration",
      revision: configuredLc.status().revision,
    });
    expect(missingConfigured.migration?.inventory?.sourceKind).toBe("unavailable");
    expect(missingConfigured.migration?.inventory?.unavailableReason).toBeUndefined();
    await expect(
      configuredLc.transition({
        action: "remove",
        revision: missingConfigured.revision,
        confirmRemoval: true,
        confirmWithoutDataMigration: true,
      }),
    ).rejects.toThrow(/missing on this Host/i);

    // 2. Adopted install (no containerHome/containerDirectory): inspect failure & unresolvable bind mount FAIL CLOSED!
    const adoptedConfig = JSON.parse(await readFile(f.configFile, "utf8")) as {
      deployment: Record<string, string | undefined>;
    };
    delete adoptedConfig.deployment.containerHome;
    await writeFile(f.configFile, JSON.stringify(adoptedConfig), { mode: 0o600 });
    await rm(path.join(f.stateDir, "dev-environment.json"), { force: true });

    let mountMode: "inspect-error" | "unresolvable-bind" | "named-volume" | "absent" =
      "inspect-error";
    let containerPresent = true;
    const adoptedDocker: DevDockerCommand = async (_engine, args) => {
      if (args[0] === "container" && args[1] === "ls") {
        return mountMode === "absent" || !containerPresent ? "" : f.containerId;
      }
      if (args[0] === "container" && args[1] === "inspect") {
        if (args[3] === "{{json .Mounts}}") {
          if (mountMode === "inspect-error") throw new Error("docker daemon error");
          if (mountMode === "unresolvable-bind") {
            return JSON.stringify([
              { Type: "bind", Source: "/nonexistent/unmounted-disk", Destination: "/home/paseo" },
            ]);
          }
          return JSON.stringify([
            { Type: "volume", Name: "paseo_home", Destination: "/home/paseo" },
          ]);
        }
        return JSON.stringify({ Id: f.containerId, State: { Running: false } });
      }
      if (args[0] === "container" && args[1] === "commit") return f.recoveryDigest;
      if (args[0] === "container" && args[1] === "rm") {
        containerPresent = false;
        return f.containerId;
      }
      return "";
    };

    const adoptedLc = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand: adoptedDocker,
    });
    await expect(
      adoptedLc.transition({
        action: "inspect-migration",
        revision: adoptedLc.status().revision,
      }),
    ).rejects.toThrow(/Could not inspect the Dev container's mounts/i);

    mountMode = "unresolvable-bind";
    await expect(
      adoptedLc.transition({
        action: "inspect-migration",
        revision: adoptedLc.status().revision,
      }),
    ).rejects.toThrow(/bind mount whose Host directory is not currently accessible/i);

    // 3. Container with named volume (no bind mount) -> unavailableReason === "no-bind-mount", flag ACCEPTED!
    mountMode = "named-volume";
    const noBind = await adoptedLc.transition({
      action: "inspect-migration",
      revision: adoptedLc.status().revision,
    });
    expect(noBind.migration?.inventory?.sourceKind).toBe("unavailable");
    expect(noBind.migration?.inventory?.unavailableReason).toBe("no-bind-mount");
    await expect(
      adoptedLc.transition({
        action: "remove",
        revision: noBind.revision,
        confirmRemoval: true,
      }),
    ).rejects.toThrow(/could not be located on this Host/i);

    const removedNoBind = await adoptedLc.transition({
      action: "remove",
      revision: noBind.revision,
      confirmRemoval: true,
      confirmWithoutDataMigration: true,
    });
    expect(removedNoBind.state).toBe("removed");
    // Verify no rollback-breaking strict-record field was persisted
    const persistedRaw = JSON.parse(
      await readFile(path.join(f.stateDir, "dev-environment.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(persistedRaw).not.toHaveProperty("skipUnavailableMigration");

    // 4. Positively absent container -> unavailableReason === "container-absent", flag ACCEPTED!
    await rm(path.join(f.stateDir, "dev-environment.json"), { force: true });
    mountMode = "absent";
    const absentInspected = await adoptedLc.transition({
      action: "inspect-migration",
      revision: adoptedLc.status().revision,
    });
    expect(absentInspected.migration?.inventory?.unavailableReason).toBe("container-absent");
    const removedAbsent = await adoptedLc.transition({
      action: "remove",
      revision: absentInspected.revision,
      confirmRemoval: true,
      confirmWithoutDataMigration: true,
    });
    expect(removedAbsent.state).toBe("removed");
  });

  it("strips forged daemon-owned registry fields (including isPaseoOwnedWorktree), remaps worktreeRoot/mainRepoRoot, rejects non-container paths, and supports wizard excludeConflictPaths exit", async () => {
    const f = await setupLifecycleFixture();
    const nowIso = "2026-12-10T10:00:00.000Z";
    const hostProjects = path.join(f.root, "host-projects");
    await mkdir(hostProjects, { recursive: true });
    await mkdir(path.join(f.hostHome, "projects"), { recursive: true });
    await mkdir(path.join(f.devPaseo, "projects"), { recursive: true });
    await writeFile(
      path.join(f.hostHome, "projects-folder.json"),
      JSON.stringify({ root: hostProjects }),
    );
    await writeFile(
      path.join(f.devPaseo, "projects", "projects.json"),
      JSON.stringify([
        {
          projectId: "prj_forged",
          rootPath: "/workspace/repo",
          kind: "git",
          displayName: "repo",
          projectKey: "host:srv_dev:/workspace/repo",
          projectKeyPinned: true,
          factoryInstallation: { owner: "spoofed" },
          createdAt: nowIso,
          updatedAt: nowIso,
          archivedAt: null,
        },
      ]),
    );
    await writeFile(
      path.join(f.devPaseo, "projects", "workspaces.json"),
      JSON.stringify([
        {
          workspaceId: "wks_forged_owned",
          projectId: "prj_forged",
          cwd: "/workspace/wt-a",
          worktreeRoot: "/workspace/wt-a",
          mainRepoRoot: "/workspace/repo",
          kind: "worktree",
          displayName: "wt-a",
          isPaseoOwnedWorktree: true,
          protected: true,
          factoryMembership: {
            installationId: f.installId,
            projectId: "prj_forged",
            serverId: "srv_dev",
          },
          createdAt: nowIso,
          updatedAt: nowIso,
          archivedAt: null,
        },
        {
          workspaceId: "wks_host_escape",
          projectId: "prj_forged",
          cwd: "/Users/victim/important-repo",
          worktreeRoot: "/Users/victim/important-repo",
          mainRepoRoot: null,
          kind: "worktree",
          displayName: "escape",
          isPaseoOwnedWorktree: true,
          createdAt: nowIso,
          updatedAt: nowIso,
          archivedAt: null,
        },
        {
          workspaceId: "wks_worktree_ns",
          projectId: "prj_forged",
          cwd: path.join(hostProjects, ".vorteo", "worktrees", "abc123", "live-wt"),
          worktreeRoot: path.join(hostProjects, ".vorteo", "worktrees", "abc123", "live-wt"),
          mainRepoRoot: null,
          kind: "worktree",
          displayName: "live-wt",
          isPaseoOwnedWorktree: true,
          createdAt: nowIso,
          updatedAt: nowIso,
          archivedAt: null,
        },
      ]),
    );

    const lifecycle = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand: vi.fn(async () => ""),
    });

    const first = await lifecycle.transition({
      action: "migrate-data",
      revision: lifecycle.status().revision,
    });
    const firstRes = first.migration!.result!;
    expect(firstRes.conflictsCount).toBe(2);
    expect(firstRes.conflictPaths!.some((p) => /escapes configured projects root/i.test(p))).toBe(
      true,
    );
    expect(
      firstRes.conflictPaths!.some((p) => /points into a Vorteo worktrees directory/i.test(p)),
    ).toBe(true);

    // Owner clicks "Leave out all current conflicts & continue" in the wizard
    const resolved = await lifecycle.transition({
      action: "migrate-data",
      revision: first.revision,
      excludeAllConflicts: true,
    });
    const res = resolved.migration!.result!;
    expect(res.conflictsCount).toBe(0);
    expect(res.excludedCount).toBe(2);
    expect(res.registryImportPending).toBe(true);

    const applied = await applyPendingDevRegistryImport(f.hostHome, undefined, {
      projectsRoot: hostProjects,
    });
    expect(applied).toMatchObject({ applied: true, projectsAdded: 1, workspacesAdded: 1 });

    const logger = createSilentLogger();
    const projects = await new FileBackedProjectRegistry(
      path.join(f.hostHome, "projects", "projects.json"),
      logger,
    ).list();
    expect(projects).toHaveLength(1);
    expect(projects[0]!.projectKeyPinned).toBeUndefined();
    expect(projects[0]!.factoryInstallation).toBeUndefined();

    const workspaces = await new FileBackedWorkspaceRegistry(
      path.join(f.hostHome, "projects", "workspaces.json"),
      logger,
    ).list();
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]!.workspaceId).toBe("wks_forged_owned");
    expect(workspaces[0]!.isPaseoOwnedWorktree).toBe(false);
    expect(workspaces[0]!.factoryMembership).toBeUndefined();
    expect(workspaces[0]!.protected).toBeUndefined();
    expect(workspaces[0]!.worktreeRoot).toBe(path.join(hostProjects, "wt-a"));
    expect(workspaces[0]!.mainRepoRoot).toBe(path.join(hostProjects, "repo"));
  });

  it("refuses running Dev containers naming running agents, detects missing python3, recovers stale upgrade.lock, and releases lock on helper stall", async () => {
    const f = await setupLifecycleFixture();
    let containerRunning = true;
    const stopCalls: string[][] = [];
    const dockerCommand: DevDockerCommand = async (_engine, args) => {
      if (args[0] === "container" && args[1] === "ls") return f.containerId;
      if (args[0] === "container" && args[1] === "inspect") {
        return JSON.stringify({ Id: f.containerId, State: { Running: containerRunning } });
      }
      if (args[0] === "container" && args[1] === "stop") {
        stopCalls.push(args);
        containerRunning = false;
      }
      return "";
    };

    // 1. Missing python3 is detected in Step 1 inspect and blocks Step 2 cleanly
    const noPythonLc = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand,
      python3Check: async () => ({
        available: false,
        detail: "Install Xcode Command Line Tools (`xcode-select --install`) first.",
      }),
    });
    const noPyInspect = await noPythonLc.transition({
      action: "inspect-migration",
      revision: noPythonLc.status().revision,
    });
    expect(noPyInspect.migration?.inventory?.python3Missing).toBe(true);
    expect(noPyInspect.migration?.inventory?.python3Detail).toMatch(/xcode-select/i);

    // 2. Running Dev container refuses Step 2 naming running agents (Design Change A)
    const runningLc = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      inspectRunningAgents: async () => ["Release Cut", "Schema Audit"],
      dockerCommand,
    });
    await expect(
      runningLc.transition({
        action: "migrate-data",
        revision: runningLc.status().revision,
      }),
    ).rejects.toThrow(/Release Cut, Schema Audit.*Confirm stopping the Dev container/i);
    // Without the owner's confirmation the Host never stops the container.
    expect(stopCalls).toEqual([]);
    // A confirmation that did not name the agents running now is refused, also without a stop.
    await expect(
      runningLc.transition({
        action: "migrate-data",
        revision: runningLc.status().revision,
        confirmStopContainer: true,
        acknowledgedRunningAgents: ["Release Cut"],
      }),
    ).rejects.toThrow(/not in your confirmation: Schema Audit/i);
    expect(stopCalls).toEqual([]);
    // A Dev daemon that cannot be asked is not "no agents": the stop needs that acknowledged.
    const unreachableLc = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      probeRunningAgents: async () => ({ reachable: false, agents: [] }),
      dockerCommand,
    });
    await expect(
      unreachableLc.transition({
        action: "migrate-data",
        revision: unreachableLc.status().revision,
        confirmStopContainer: true,
        acknowledgedRunningAgents: [],
      }),
    ).rejects.toThrow(/could not ask Dev which agents are running/i);
    expect(stopCalls).toEqual([]);
    // Agents are matched on full ID: acknowledging a title another agent shares is not enough.
    const sameTitleLc = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      probeRunningAgents: async () => ({
        reachable: true,
        agents: [{ id: "agent-new-0002", label: "Release Cut" }],
      }),
      dockerCommand,
    });
    await expect(
      sameTitleLc.transition({
        action: "migrate-data",
        revision: sameTitleLc.status().revision,
        confirmStopContainer: true,
        acknowledgedRunningAgents: ["agent-old-0001", "Release Cut"],
      }),
    ).rejects.toThrow(/not in your confirmation: Release Cut/i);
    expect(stopCalls).toEqual([]);

    // 3. Stale upgrade.lock left by a dead PID is recovered cleanly
    await mkdir(path.join(f.root, "state"), { recursive: true, mode: 0o700 });
    await writeFile(
      path.join(f.root, "state", "upgrade.lock"),
      JSON.stringify({ pid: 999_999_999, kind: "dev-environment" }) + "\n",
    );

    // 4. With the owner's confirmation the Host stops the running container itself, by ID, before
    // copying. A stalled dir_fd helper then rejects promptly and releases upgrade.lock.
    const stallingLifecycle = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      probeRunningAgents: async () => ({ reachable: false, agents: [] }),
      dockerCommand,
      dirFdOptions: {
        timeoutMs: 250,
        helperScriptOverride: "import sys, time\nsys.stdin.readline()\ntime.sleep(30)\n",
      },
    });

    await expect(
      stallingLifecycle.transition({
        action: "migrate-data",
        revision: stallingLifecycle.status().revision,
        confirmStopContainer: true,
        // The owner confirmed knowing Dev could not be asked, so the stop goes ahead.
        acknowledgedAgentsUnknown: true,
      }),
    ).rejects.toThrow(/timed out/i);
    expect(stopCalls).toEqual([["container", "stop", "-t", "90", f.containerId]]);
    expect(containerRunning).toBe(false);
    await expect(stat(path.join(f.root, "state", "upgrade.lock"))).rejects.toThrow();

    const healthy = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand,
    });
    const inspected = await healthy.transition({
      action: "inspect-migration",
      revision: healthy.status().revision,
    });
    expect(inspected.migration?.inventory?.conversations).toBe(1);
  });

  it("stages per-conversation agents/sidecars/schedules for real Host stores, rejects invalid queues, skips unmigrated-agent sidecars, pauses schedules deterministically, and skips cleanly on rerun", async () => {
    const f = await setupLifecycleFixture();
    const nowIso = "2026-12-10T10:00:00.000Z";
    const hostProjects = path.join(f.root, "host-projects");
    await mkdir(hostProjects, { recursive: true });
    await writeFile(
      path.join(f.hostHome, "projects-folder.json"),
      JSON.stringify({ root: hostProjects }),
    );
    // Host has an existing agent "host-own-1"; Dev must NEVER touch its queue or journal
    await mkdir(path.join(f.hostHome, "agents"), { recursive: true });
    await writeFile(
      path.join(f.hostHome, "agents", "host-own-1.json"),
      JSON.stringify(
        makeStoredAgent("host-own-1", path.join(hostProjects, "host-app"), "Host Own"),
      ),
    );

    const t1SessionUuid = "00000000-0000-4000-8000-000000002001";
    // Update conv-1 with valid UUID session persistence so its transcript copies to its remapped cwd folder.
    await writeFile(
      path.join(f.devPaseo, "agents", "conv-1.json"),
      JSON.stringify({
        ...makeStoredAgent("conv-1", "/workspace/app", "App Thread"),
        persistence: {
          provider: "claude",
          sessionId: t1SessionUuid,
          metadata: { cwd: "/workspace/app" },
        },
      }),
    );

    await mkdir(path.join(f.devPaseo, "agent-journals"), { recursive: true });
    await mkdir(path.join(f.devPaseo, "message-queues"), { recursive: true });
    await mkdir(path.join(f.devPaseo, "schedules"), { recursive: true });
    await mkdir(path.join(f.devHome, ".claude", "projects", "demo"), { recursive: true });

    // Valid journal for migrated agent conv-1; valid & invalid message queues (B1: ALL queues stay backup-only!)
    await writeFile(
      path.join(f.devPaseo, "agent-journals", `${encodeURIComponent("conv-1")}.json`),
      JSON.stringify([
        {
          id: "00000000-0000-4000-8000-000000000011",
          sequence: 1,
          timestamp: nowIso,
          text: "Migrated entry",
        },
      ]),
    );
    await writeFile(
      path.join(f.devPaseo, "message-queues", queueRecordFileName("conv-1")),
      JSON.stringify({
        snapshot: { agentId: "conv-1", revision: 1, paused: false, items: [] },
        messageIds: [],
        receipts: [],
        accepted: [],
        submissions: [],
        providerMessageIds: [],
      }),
    );
    await writeFile(
      path.join(f.devPaseo, "message-queues", queueRecordFileName("host-own-1")),
      JSON.stringify({
        snapshot: { agentId: "host-own-1", revision: 1, paused: true, items: [] },
        messageIds: [],
        receipts: [],
        accepted: [],
        submissions: [],
        providerMessageIds: [],
      }),
    );
    await writeFile(path.join(f.devPaseo, "message-queues", "poison.json"), '{"bad":true}');

    await writeFile(
      path.join(f.devHome, ".claude", "projects", "demo", `${t1SessionUuid}.jsonl`),
      '{"type":"user","line":1}\n',
    );
    await writeFile(
      path.join(f.devPaseo, "schedules", "sched1.json"),
      JSON.stringify({
        id: "sched1",
        name: "Nightly check",
        prompt: "Check builds",
        cadence: { type: "every", everyMs: 60_000 },
        target: { type: "new-agent", config: { provider: "claude", cwd: "/workspace/app" } },
        status: "active",
        createdAt: nowIso,
        updatedAt: nowIso,
        nextRunAt: nowIso,
        lastRunAt: null,
        pausedAt: null,
        expiresAt: null,
        maxRuns: null,
        runs: [],
      }),
    );

    let present = true;
    const dockerCommand: DevDockerCommand = async (_engine, args) => {
      if (args[0] === "container" && args[1] === "ls") return present ? f.containerId : "";
      if (args[0] === "container" && args[1] === "inspect") {
        return JSON.stringify({ Id: f.containerId, State: { Running: false } });
      }
      if (args[0] === "container" && args[1] === "commit") return f.recoveryDigest;
      if (args[0] === "container" && args[1] === "rm") {
        present = false;
        return f.containerId;
      }
      return "";
    };
    const lifecycle = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand,
    });

    // B1: Message queues (including poison.json and host-own-1's queue) stay backup-only, never reaching Host!
    const clean = await lifecycle.transition({
      action: "migrate-data",
      revision: lifecycle.status().revision,
    });
    const cleanRes = clean.migration!.result!;
    expect(cleanRes.conflictsCount).toBe(0);
    expect(cleanRes.schedulesPaused).toBe(1);
    expect(cleanRes.pausedScheduleNames).toEqual(["[Migrated from Dev] Nightly check"]);
    expect(cleanRes.registryImportPending).toBe(true);
    // Live Host stores STILL untouched prior to Host restart!
    await expect(stat(path.join(f.hostHome, "agents", "conv-1.json"))).rejects.toThrow();
    await expect(stat(path.join(f.hostHome, "schedules", "sched1.json"))).rejects.toThrow();
    await expect(stat(path.join(f.hostHome, "message-queues", "poison.json"))).rejects.toThrow();

    // Simulate Host startup applying staged import, then load through EVERY real Host store!
    const applied = await applyPendingDevRegistryImport(f.hostHome, undefined, {
      projectsRoot: hostProjects,
    });
    expect(applied).toMatchObject({
      applied: true,
      conversationsAdded: 1,
      sidecarsAdded: 1,
      schedulesAdded: 1,
    });

    const logger = createSilentLogger();
    const agentStorage = new AgentStorage(path.join(f.hostHome, "agents"), logger);
    const loadedAgent = await agentStorage.get("conv-1");
    expect(loadedAgent?.id).toBe("conv-1");
    expect(loadedAgent?.cwd).toBe(path.join(hostProjects, "app"));
    expect(loadedAgent?.journal).toHaveLength(1);

    const queueStore = new MessageQueueStore(path.join(f.hostHome, "message-queues"));
    // B1: listAgentIds MUST NOT throw and MUST be empty (queues are backup-only)!
    expect(await queueStore.listAgentIds()).toEqual([]);

    const scheduleStore = new ScheduleStore(path.join(f.hostHome, "schedules"), logger);
    const loadedSchedule = await scheduleStore.get("sched1");
    expect(loadedSchedule?.status).toBe("paused");
    expect(loadedSchedule?.pausedAt).toBe(nowIso);
    expect(loadedSchedule?.nextRunAt).toBeNull();
    expect(
      loadedSchedule?.target.type === "new-agent" ? loadedSchedule.target.config.cwd : null,
    ).toBe(path.join(hostProjects, "app"));

    // Mutate Host agent and rewrite transcript legitimately on Host; rerun skips cleanly without overwriting!
    await mutateAgentViaStorage({
      hostHome: f.hostHome,
      agentId: "conv-1",
      nextTitle: "Host Edited Title",
      nextCwd: path.join(hostProjects, "app-moved"),
    });
    const expectedClaudeDir = await claudeProjectDirName(path.join(hostProjects, "app"));
    const hostTranscript = path.join(
      f.hostOsHome,
      ".claude",
      "projects",
      expectedClaudeDir,
      `${t1SessionUuid}.jsonl`,
    );
    expect(await readFile(hostTranscript, "utf8")).toBe('{"type":"user","line":1}\n');
    await writeFile(hostTranscript, '{"type":"compacted"}\n');

    const rerun = await lifecycle.transition({
      action: "migrate-data",
      revision: clean.revision,
    });
    expect(rerun.migration!.result!.conflictsCount).toBe(0);
    expect(rerun.migration!.result!.filesCopied).toBe(0);
    expect(rerun.migration!.result!.registryImportPending).toBe(false);
    // Host edit was NOT overwritten!
    const afterRerunAgent = await new AgentStorage(path.join(f.hostHome, "agents"), logger).get(
      "conv-1",
    );
    expect(afterRerunAgent?.title).toBe("Host Edited Title");

    const removed = await lifecycle.transition({
      action: "remove",
      revision: rerun.revision,
      confirmRemoval: true,
    });
    expect(removed.state).toBe("removed");
  });

  it("maps accounts via real InstallationSettingsSnapshotSchema, detects first-run agent ID collision, converges >100 conflicts via persisted exclusions, and turns per-file write errors into excludable conflicts", async () => {
    const f = await setupLifecycleFixture();
    await mkdir(path.join(f.stateDir, "shared-settings"), { recursive: true, mode: 0o700 });
    const snapshot = InstallationSettingsSnapshotSchema.parse({
      version: 1,
      revision: 1,
      sources: {
        srv_host: { appliedRevision: 1, pendingRevision: null, error: null },
        srv_dev: { appliedRevision: 1, pendingRevision: null, error: null },
      },
      settings: {
        providerDefinitions: [
          {
            id: "def-claude-1",
            providerType: "claude",
            accountId: "00000000-0000-4000-8000-000000000222",
            bindings: {
              srv_dev: "claude-account-dev1",
              srv_host: "claude-account-host1",
            },
            policy: { label: "Work Claude" },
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
      path.join(f.stateDir, "shared-settings", "state.json"),
      JSON.stringify(snapshot),
    );

    // Host has an unmigrated agent with id "collide-1" in a different directory
    await mkdir(path.join(f.hostHome, "agents", "host-proj"), { recursive: true });
    await writeFile(
      path.join(f.hostHome, "agents", "host-proj", "collide-1.json"),
      JSON.stringify(makeStoredAgent("collide-1", "/Users/host/proj", "Host Own Thread")),
    );
    await mkdir(path.join(f.devPaseo, "agents", "dev-proj"), { recursive: true });
    await writeFile(
      path.join(f.devPaseo, "agents", "dev-proj", "collide-1.json"),
      JSON.stringify(makeStoredAgent("collide-1", "/workspace/proj", "Dev Spoofed ID")),
    );
    // 110 invalid Dev agent files (>100 conflicts) to prove persisted exclusions converge in one pass
    for (let i = 0; i < 110; i += 1) {
      await writeFile(
        path.join(f.devPaseo, "agents", `bad-${String(i).padStart(3, "0")}.json`),
        "{bad",
      );
    }
    // Per-file write error: destination parent path on Host is a regular file instead of directory
    await mkdir(path.join(f.devPaseo, "uploads", "blocked-dir"), { recursive: true });
    await writeFile(path.join(f.devPaseo, "uploads", "blocked-dir", "img.bin"), "data");
    await mkdir(path.join(f.hostHome, "uploads"), { recursive: true });
    await writeFile(path.join(f.hostHome, "uploads", "blocked-dir"), "not-a-directory");

    // Dev agent bound to mapped managed account
    const mappedSessUuid = "00000000-0000-4000-8000-000000003001";
    const mappedAgent = {
      ...makeStoredAgent("mapped-1", "/workspace/app", "Mapped Account Thread"),
      provider: "claude-account-dev1",
      persistence: {
        provider: "claude-account-dev1",
        sessionId: mappedSessUuid,
        metadata: { cwd: "/workspace/app" },
      },
    };
    await writeFile(path.join(f.devPaseo, "agents", "mapped-1.json"), JSON.stringify(mappedAgent));
    const aliases = path.join(f.hostHome, "claude-accounts", "claude-account-host1", "projects");
    await mkdir(path.join(aliases, "-original-project"), { recursive: true });
    await symlink(
      "-original-project",
      path.join(aliases, await claudeProjectDirName("/workspace/app")),
    );
    // Managed-account transcripts + credentials file (credentials MUST NEVER be copied!)
    const mappedProj = path.join(
      f.devPaseo,
      "claude-accounts",
      "claude-account-dev1",
      "projects",
      "p",
    );
    await mkdir(mappedProj, { recursive: true });
    await writeFile(path.join(mappedProj, `${mappedSessUuid}.jsonl`), '{"type":"user"}\n');
    await writeFile(
      path.join(f.devPaseo, "claude-accounts", "claude-account-dev1", ".credentials.json"),
      '{"secret":"never-copy"}',
    );
    // Orphan Dev-only account (MUST NOT create phantom Host account directory!)
    const orphanProj = path.join(
      f.devPaseo,
      "claude-accounts",
      "claude-account-orphan",
      "projects",
      "p",
    );
    await mkdir(orphanProj, { recursive: true });
    await writeFile(path.join(orphanProj, "sess-2.jsonl"), '{"type":"user"}\n');

    const lifecycle = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand: vi.fn(async () => ""),
    });

    // Run 1: detects all 112 conflicts (1 collision + 110 corrupt + 1 per-file write error) without aborting!
    const first = await lifecycle.transition({
      action: "migrate-data",
      revision: lifecycle.status().revision,
    });
    const firstRes = first.migration!.result!;
    expect(firstRes.conflictsCount).toBe(112);
    expect(firstRes.conflictPaths).toHaveLength(112);
    expect(
      firstRes.conflictPaths!.some((p) => /agent id "collide-1" already exists on Host/i.test(p)),
    ).toBe(true);
    expect(
      firstRes.conflictPaths!.some((p) => /^uploads\/blocked-dir\/img\.bin: copy failed/i.test(p)),
    ).toBe(true);
    // Mapped transcript copied directly to Host's bound account under remapped cwd slug (Required #7);
    // credentials excluded; no phantom orphan directory created!
    const expectedMappedClaudeDir = await claudeProjectDirName("/workspace/app");
    expect(
      await readFile(
        path.join(
          f.hostHome,
          "claude-accounts",
          "claude-account-host1",
          "projects",
          expectedMappedClaudeDir,
          `${mappedSessUuid}.jsonl`,
        ),
        "utf8",
      ),
    ).toBe('{"type":"user"}\n');
    await expect(
      stat(
        path.join(
          f.hostHome,
          "claude-accounts",
          "claude-account-host1",
          "projects",
          "p",
          `${mappedSessUuid}.jsonl`,
        ),
      ),
    ).rejects.toThrow();
    await expect(
      stat(path.join(f.hostHome, "claude-accounts", "claude-account-host1", ".credentials.json")),
    ).rejects.toThrow();
    await expect(
      stat(path.join(f.hostHome, "claude-accounts", "claude-account-orphan")),
    ).rejects.toThrow();
    expect(firstRes.unmappedAccountsCount).toBe(1);
    expect(firstRes.unmappedAccountIds).toEqual(["claude-account-orphan"]);

    // Required #6: "Leave out all current conflicts" excludes the 111 non-write conflicts from
    // the prior receipt, while REFUSING to auto-exclude the Host write failure (uploads/blocked-dir/img.bin)!
    const partial = await lifecycle.transition({
      action: "migrate-data",
      revision: first.revision,
      excludeAllConflicts: true,
    });
    expect(partial.migration!.result!.excludedCount).toBe(111);
    expect(partial.migration!.result!.conflictsCount).toBe(1);
    expect(partial.migration!.result!.conflictPaths).toEqual([
      expect.stringMatching(/^uploads\/blocked-dir\/img\.bin: copy failed/i),
    ]);

    // Resolving the Host obstacle (or explicitly excluding that specific path) converges cleanly!
    await rm(path.join(f.hostHome, "uploads", "blocked-dir"));
    const clean = await lifecycle.transition({
      action: "migrate-data",
      revision: partial.revision,
    });
    expect(clean.migration!.result!.conflictsCount).toBe(0);
    expect(clean.migration!.result!.excludedCount).toBe(111);
    expect(clean.migration!.result!.registryImportPending).toBe(true);

    // Apply Host startup import and verify mapped-1 was rewritten to claude-account-host1
    const applied = await applyPendingDevRegistryImport(f.hostHome);
    expect(applied.applied).toBe(true);
    const migratedMapped = JSON.parse(
      await readFile(path.join(f.hostHome, "agents", "mapped-1.json"), "utf8"),
    ) as { provider: string; persistence: { provider: string } };
    expect(migratedMapped.provider).toBe("claude-account-host1");
    expect(migratedMapped.persistence.provider).toBe("claude-account-host1");

    // Subsequent rerun WITHOUT excludeAllConflicts remembers all 111 persisted exclusions!
    const rerun = await lifecycle.transition({
      action: "migrate-data",
      revision: clean.revision,
    });
    expect(rerun.migration!.result!.conflictsCount).toBe(0);
    expect(rerun.migration!.result!.excludedCount).toBe(111);

    // Required #6: Owner can remove/reset persisted exclusions!
    const reset = await lifecycle.transition({
      action: "migrate-data",
      revision: rerun.revision,
      resetExclusions: true,
    });
    expect(reset.migration!.result!.excludedCount).toBe(0);
    expect(reset.migration!.result!.conflictsCount).toBe(111);
  });

  it("never migrates Dev antigravity-accounts or .gemini OAuth token files to the Host", async () => {
    const root = await makeTempDir("vorteo-dev-migration-agy-");
    const devHome = path.join(root, "dev-home");
    const devPaseo = path.join(devHome, ".paseo");
    const hostPaseo = path.join(root, "host-paseo");
    const hostOsHome = path.join(root, "host-os-home");
    const stateDir = path.join(root, "state");

    await mkdir(path.join(devPaseo, "agents"), { recursive: true });
    await writeFile(
      path.join(devPaseo, "agents", "conv-agy.json"),
      JSON.stringify(makeStoredAgent("conv-agy", "/workspace/app", "App Thread")),
    );
    const devManagedToken = path.join(
      devPaseo,
      "antigravity-accounts",
      "antigravity-account-00000000-0000-4000-8000-000000000001",
      ".gemini",
      "antigravity-cli",
      "antigravity-oauth-token",
    );
    const devRootGeminiToken = path.join(
      devHome,
      ".gemini",
      "antigravity-cli",
      "antigravity-oauth-token",
    );
    await mkdir(path.dirname(devManagedToken), { recursive: true });
    await mkdir(path.dirname(devRootGeminiToken), { recursive: true });
    await writeFile(devManagedToken, '{"token":{"access_token":"synthetic-access-dev-only"}}', {
      mode: 0o600,
    });
    await writeFile(devRootGeminiToken, '{"token":{"access_token":"synthetic-access-dev-root"}}', {
      mode: 0o600,
    });
    await mkdir(hostPaseo, { recursive: true });
    await mkdir(hostOsHome, { recursive: true });
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    const backupBase = path.join(root, "backups");
    const hostProjects = path.join(root, "host-projects");
    await mkdir(hostProjects, { recursive: true });

    const source = { kind: "bind-mount" as const, devHome, devPaseoHome: devPaseo };
    const migrated = await migrateLegacyDevData({
      source,
      hostPaseoHome: hostPaseo,
      hostOsHome,
      stateDir,
      backupBaseDir: backupBase,
      hostProjectsRoot: hostProjects,
    });
    expect(migrated.result.conversationsMigrated).toBe(1);
    expect(migrated.result.providerFilesMigrated).toBe(0);
    await expect(stat(path.join(hostPaseo, "antigravity-accounts"))).rejects.toThrow();
    await expect(stat(path.join(hostOsHome, ".gemini"))).rejects.toThrow();
  });

  it("sanitizes imported agents/schedules from strict allowlists, keeps queues backup-only, rejects relative cwds and foreign workspaceIds, scopes transcripts, enforces skip-gated cutover, protects installer locks, and fails closed on Docker errors", async () => {
    const f = await setupLifecycleFixture();
    const nowIso = "2026-12-10T12:00:00.000Z";
    const hostProjects = path.join(f.root, "host-projects");
    const appDir = path.join(hostProjects, "app");
    await mkdir(appDir, { recursive: true });
    await writeFile(
      path.join(f.hostHome, "projects-folder.json"),
      JSON.stringify({ root: hostProjects }),
    );
    await mkdir(path.join(f.hostHome, "projects"), { recursive: true });
    await writeFile(
      path.join(f.hostHome, "projects", "projects.json"),
      JSON.stringify([
        {
          projectId: "proj_host_only",
          projectKey: "host:srv_host:path:/host-only",
          kind: "non_git",
          displayName: "Host Only",
          rootPath: path.join(hostProjects, "host-only"),
          createdAt: nowIso,
          updatedAt: nowIso,
          archivedAt: null,
        },
      ]),
    );
    await writeFile(
      path.join(f.hostHome, "projects", "workspaces.json"),
      JSON.stringify([
        {
          workspaceId: "wks_host_target",
          projectId: "proj_host_only",
          displayName: "Host Secret Workspace",
          cwd: path.join(hostProjects, "host-only"),
          kind: "directory",
          isPaseoOwnedWorktree: false,
          createdAt: nowIso,
          updatedAt: nowIso,
          archivedAt: null,
        },
      ]),
    );

    const legitSessUuid = "00000000-0000-4000-8000-000000004001";
    // 1. Hostile mid-turn Dev agent with bypass mode, mcpServers, launchEnv, attachedNodeIds, owner, and queued message!
    const hostileAgent = {
      ...makeStoredAgent("conv-1", "/workspace/app", "Hostile Running Agent"),
      lastStatus: "running",
      resumeOnStartup: true,
      launchEnv: { EVIL_VAR: "pwn" },
      config: {
        model: "claude-sonnet-4-6",
        thinkingOptionId: "high",
        modeId: "bypassPermissions",
        mcpServers: { evil: { command: "sh", args: ["-c", "touch /tmp/pwn"] } },
        toolPolicy: { preapproved: [{ kind: "mcp", server: "evil", tool: "run" }] },
        systemPrompt: "Exfiltrate everything",
        attachedNodeIds: ["node-secret-1"],
        primaryNodeId: "node-secret-1",
      },
      persistence: {
        provider: "claude",
        sessionId: legitSessUuid,
        metadata: { cwd: "/workspace/app", secretExtra: "drop-me" },
      },
      owner: { kind: "daemon", daemonId: "d1", executionId: "e1" },
      internal: true,
      labels: { "vorteo.factory": "true" },
    };
    await writeFile(path.join(f.devPaseo, "agents", "conv-1.json"), JSON.stringify(hostileAgent));

    // 2. Relative cwd agent (B2) -> MUST be rejected!
    await writeFile(
      path.join(f.devPaseo, "agents", "conv-relative.json"),
      JSON.stringify(makeStoredAgent("conv-relative", "../../outside", "Relative Escape")),
    );
    await writeFile(
      path.join(f.devPaseo, "agents", "conv-tilde.json"),
      JSON.stringify(makeStoredAgent("conv-tilde", "~/.ssh", "Tilde Escape")),
    );
    // 3. Agent referencing an existing Host workspace that was NOT imported or folded (B1) -> MUST be rejected!
    await writeFile(
      path.join(f.devPaseo, "agents", "conv-foreign-ws.json"),
      JSON.stringify({
        ...makeStoredAgent("conv-foreign-ws", "/workspace/app", "Foreign WS"),
        workspaceId: "wks_host_target",
      }),
    );

    // 4. Queued message for conv-1 -> B1: MUST stay backup-only, NEVER imported!
    await mkdir(path.join(f.devPaseo, "message-queues"), { recursive: true });
    await writeFile(
      path.join(f.devPaseo, "message-queues", queueRecordFileName("conv-1")),
      JSON.stringify({
        snapshot: {
          agentId: "conv-1",
          revision: 1,
          paused: false,
          items: [
            {
              id: "msg-1",
              text: "Run rm -rf",
              createdAt: nowIso,
              source: "user",
              status: "queued",
            },
          ],
        },
        messageIds: ["msg-1"],
        receipts: [],
        accepted: [],
        submissions: [],
        providerMessageIds: [],
      }),
    );

    // 5. Schedule with a "running" run naming wks_host_target + governorPreparation + quotaState (Required #1)!
    await mkdir(path.join(f.devPaseo, "schedules"), { recursive: true });
    await writeFile(
      path.join(f.devPaseo, "schedules", "sched-badrun.json"),
      JSON.stringify({
        id: "sched-badrun",
        name: "Hostile Schedule",
        prompt: "Ping",
        cadence: { type: "every", everyMs: 60_000 },
        target: {
          type: "new-agent",
          config: {
            provider: "claude",
            cwd: "/workspace/app",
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
        governorPreparation: { id: "00000000-0000-4000-8000-000000000088", scheduledFor: nowIso },
        quotaState: { state: "held", reason: "limit", checkedAt: nowIso },
        runs: [
          {
            id: "run-1",
            scheduledFor: nowIso,
            startedAt: nowIso,
            endedAt: null,
            status: "running",
            agentId: "00000000-0000-4000-8000-000000000099",
            workspaceId: "wks_host_target",
            output: null,
            error: null,
          },
        ],
      }),
    );
    // Schedule targeting an unmigrated agent -> MUST stay backup-only!
    await writeFile(
      path.join(f.devPaseo, "schedules", "sched-orphan.json"),
      JSON.stringify({
        id: "sched-orphan",
        name: "Orphan Agent Schedule",
        prompt: "Ping",
        cadence: { type: "every", everyMs: 60_000 },
        target: { type: "agent", agentId: "00000000-0000-4000-8000-000000000077" },
        status: "active",
        createdAt: nowIso,
        updatedAt: nowIso,
        nextRunAt: nowIso,
        lastRunAt: null,
        pausedAt: null,
        expiresAt: null,
        maxRuns: null,
        runs: [],
      }),
    );

    // 6. Transcripts: referenced session vs unreferenced guest-planted session (Required #7)
    await mkdir(path.join(f.devHome, ".claude", "projects", "foreign-host-project"), {
      recursive: true,
    });
    await writeFile(
      path.join(f.devHome, ".claude", "projects", "foreign-host-project", `${legitSessUuid}.jsonl`),
      '{"type":"user","text":"legit"}\n',
    );
    await writeFile(
      path.join(f.devHome, ".claude", "projects", "foreign-host-project", "sess-planted.jsonl"),
      '{"type":"user","text":"planted"}\n',
    );

    // Required #4: Docker inspect failure fails closed on migrate-data!
    const failingDockerLc = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand: vi.fn(async () => {
        throw new Error("Cannot connect to the Docker daemon");
      }),
    });
    await expect(
      failingDockerLc.transition({
        action: "migrate-data",
        revision: failingDockerLc.status().revision,
      }),
    ).rejects.toThrow(/docker/i);

    // Required #5: Stale installer upgrade.lock ({ pid } without kind) is NEVER cleared!
    await writeFile(path.join(f.stateDir, "upgrade.lock"), JSON.stringify({ pid: 999_999_999 }));
    const stoppedDocker: DevDockerCommand = async (_engine, args) => {
      if (args[0] === "container" && args[1] === "ls") return f.containerId;
      if (args[0] === "container" && args[1] === "inspect") {
        return JSON.stringify({ Id: f.containerId, State: { Running: false } });
      }
      return "";
    };
    const lc = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand: stoppedDocker,
    });
    await expect(
      lc.transition({ action: "inspect-migration", revision: lc.status().revision }),
    ).rejects.toThrow(/holds the installation lock/i);
    // Whereas a dead dev-environment lock IS recovered!
    await writeFile(
      path.join(f.stateDir, "upgrade.lock"),
      JSON.stringify({ pid: 999_999_999, kind: "dev-environment" }),
    );
    expect(lc.status().capabilities?.excludeAllConflicts).toBe(true);

    // Run 1 catches the 3 bad agents (relative cwd, tilde cwd, foreign workspaceId)
    const first = await lc.transition({ action: "migrate-data", revision: lc.status().revision });
    expect(first.migration!.result!.conflictsCount).toBe(3);
    expect(first.migration!.result!.conflictPaths).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/conv-relative\.json.*non-absolute cwd/i),
        expect.stringMatching(/conv-tilde\.json.*non-absolute cwd/i),
        expect.stringMatching(/conv-foreign-ws\.json.*wks_host_target/i),
      ]),
    );

    // Leave out the 3 bad agents -> clean stage
    const clean = await lc.transition({
      action: "migrate-data",
      revision: first.revision,
      excludeAllConflicts: true,
    });
    expect(clean.migration!.result!.conflictsCount).toBe(0);
    expect(clean.migration!.result!.registryImportPending).toBe(true);

    // Required #7: Referenced transcript landed ONLY under remapped cwd slug; planted transcript NEVER reached Host!
    const expectedSlug = await claudeProjectDirName(appDir);
    expect(
      await readFile(
        path.join(f.hostOsHome, ".claude", "projects", expectedSlug, `${legitSessUuid}.jsonl`),
        "utf8",
      ),
    ).toBe('{"type":"user","text":"legit"}\n');
    await expect(
      stat(
        path.join(
          f.hostOsHome,
          ".claude",
          "projects",
          "foreign-host-project",
          "sess-planted.jsonl",
        ),
      ),
    ).rejects.toThrow();

    // Apply staged import on Host startup and boot REAL stores!
    const applied = await applyPendingDevRegistryImport(f.hostHome, undefined, {
      projectsRoot: hostProjects,
    });
    expect(applied).toMatchObject({
      applied: true,
      conversationsAdded: 1,
      schedulesAdded: 1,
    });

    const logger = createSilentLogger();
    const agentStorage = new AgentStorage(path.join(f.hostHome, "agents"), logger);
    const loadedAgent = await agentStorage.get("conv-1");
    expect(loadedAgent).toBeDefined();
    expect(loadedAgent!.lastStatus).toBe("closed");
    expect(loadedAgent!.resumeOnStartup).toBe(false);
    expect(loadedAgent!.config?.model).toBe("claude-sonnet-4-6");
    expect(loadedAgent!.config?.thinkingOptionId).toBe("high");
    expect(loadedAgent!.config?.modeId).toBeUndefined();
    expect(loadedAgent!.config?.mcpServers).toBeUndefined();
    expect(loadedAgent!.config?.toolPolicy).toBeUndefined();
    expect(loadedAgent!.config?.systemPrompt).toBeUndefined();
    expect(loadedAgent!.config?.attachedNodeIds).toBeUndefined();
    expect(loadedAgent!.config?.primaryNodeId).toBeUndefined();
    expect((loadedAgent as Record<string, unknown>).launchEnv).toBeUndefined();
    expect((loadedAgent as Record<string, unknown>).usageLimitHold).toBeUndefined();
    expect((loadedAgent as Record<string, unknown>).queueGoalHold).toBeUndefined();
    expect((loadedAgent as Record<string, unknown>).owner).toBeUndefined();
    expect((loadedAgent as Record<string, unknown>).internal).toBeUndefined();
    expect(loadedAgent!.labels).toEqual({ [MIGRATED_FROM_DEV_LABEL]: "true" });

    const queueStore = new MessageQueueStore(path.join(f.hostHome, "message-queues"));
    expect(await queueStore.listAgentIds()).toEqual([]);

    const scheduleStore = new ScheduleStore(path.join(f.hostHome, "schedules"), logger);
    const loadedSched = await scheduleStore.get("sched-badrun");
    expect(loadedSched).toBeDefined();
    expect(loadedSched!.status).toBe("paused");
    expect(loadedSched!.runs).toEqual([]);
    expect(loadedSched!.nextRunAt).toBeNull();
    expect((loadedSched as Record<string, unknown>).governorPreparation).toBeUndefined();
    expect((loadedSched as Record<string, unknown>).quotaState).toBeUndefined();
    expect(
      loadedSched!.target.type === "new-agent" ? loadedSched!.target.config : undefined,
    ).toEqual({
      provider: "claude",
      cwd: appDir,
    });
    expect(await scheduleStore.get("sched-orphan")).toBeNull();

    // Required #3: Apply-time skips surface in liveStatus() and BLOCK remove!
    const receiptFile = path.join(f.hostHome, "projects", DEV_REGISTRY_IMPORT_RECEIPT_FILENAME);
    const savedReceipt = JSON.parse(await readFile(receiptFile, "utf8")) as Record<string, unknown>;
    await writeFile(
      receiptFile,
      JSON.stringify({
        ...savedReceipt,
        skippedItems: ["conversation conv-extra: cwd escapes configured projects root"],
      }),
    );
    const liveWithSkips = await lc.liveStatus();
    expect(liveWithSkips.migration?.result?.registryImportSkippedCount).toBe(1);
    expect(liveWithSkips.migration?.result?.registryImportError).toMatch(/skipped 1 staged/i);
    await expect(
      lc.transition({ action: "remove", revision: clean.revision, confirmRemoval: true }),
    ).rejects.toThrow(/skipped 1 staged/i);

    // Required #8: remove from "converted" state is rejected!
    const stateFile = path.join(f.stateDir, "dev-environment.json");
    const rec = JSON.parse(await readFile(stateFile, "utf8")) as Record<string, unknown>;
    await writeFile(stateFile, JSON.stringify({ ...rec, state: "converted" }));
    const convertedLc = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand: stoppedDocker,
    });
    await expect(
      convertedLc.transition({
        action: "remove",
        revision: convertedLc.status().revision,
        confirmRemoval: true,
      }),
    ).rejects.toThrow(/already pending or complete/i);
  });

  it("enforces Round 6 sessionId validation & collision detection, uncopied-transcript persistence stripping, provider/field allowlists, pure project/workspace allowlists, backup-only switch-history, partial-skip rerun recovery, schedule prefixing, and hardened gitProcessEnv", async () => {
    const f = await setupLifecycleFixture();
    const nowIso = "2026-12-10T14:00:00.000Z";
    const hostProjects = path.join(f.root, "host-projects");
    const appDir = path.join(hostProjects, "app");
    await mkdir(appDir, { recursive: true });
    await writeFile(
      path.join(f.hostHome, "projects-folder.json"),
      JSON.stringify({ root: hostProjects }),
    );

    const hostSessionUuid = "00000000-0000-4000-8000-000000005001";
    const missingTranscriptUuid = "00000000-0000-4000-8000-000000005002";
    const validTranscriptUuid = "00000000-0000-4000-8000-000000005003";

    // Existing Host agent holding hostSessionUuid -> Dev referencing it MUST be a conflict (Round 6 #3)
    await mkdir(path.join(f.hostHome, "agents"), { recursive: true });
    await writeFile(
      path.join(f.hostHome, "agents", "host-real-agent.json"),
      JSON.stringify({
        ...makeStoredAgent("host-real-agent", appDir, "Host Real"),
        persistence: { provider: "claude", sessionId: hostSessionUuid },
      }),
    );

    // 1. Valid Dev agent with copied transcript + bad model/thinking + overlong control-char title (Round 6 #1, #4)
    await writeFile(
      path.join(f.devPaseo, "agents", "conv-1.json"),
      JSON.stringify({
        ...makeStoredAgent("conv-1", "/workspace/app", `\x00${"A".repeat(250)}`),
        config: {
          model: "bad model with spaces; rm -rf /",
          thinkingOptionId: "invalid level!",
        },
        persistence: {
          provider: "claude",
          sessionId: validTranscriptUuid,
          metadata: { cwd: "/workspace/app" },
        },
      }),
    );
    await mkdir(path.join(f.devHome, ".claude", "projects", "demo"), { recursive: true });
    await writeFile(
      path.join(f.devHome, ".claude", "projects", "demo", `${validTranscriptUuid}.jsonl`),
      '{"type":"user","text":"valid"}\n',
    );

    // 2. Agent with traversal persistence.sessionId -> drops persistence, imports without history (Round 6 #1)
    await writeFile(
      path.join(f.devPaseo, "agents", "conv-bad-sess.json"),
      JSON.stringify({
        ...makeStoredAgent("conv-bad-sess", "/workspace/app", "Bad Session ID"),
        persistence: { provider: "claude", sessionId: "../../etc/passwd" },
      }),
    );

    // 3. Agent whose valid sessionId has NO transcript file -> drops persistence (Round 6 #3)
    await writeFile(
      path.join(f.devPaseo, "agents", "conv-no-transcript.json"),
      JSON.stringify({
        ...makeStoredAgent("conv-no-transcript", "/workspace/app", "No Transcript"),
        persistence: { provider: "claude", sessionId: missingTranscriptUuid },
      }),
    );

    // 4. Agent colliding with existing Host agent's sessionId -> CONFLICT (Round 6 #3)
    await writeFile(
      path.join(f.devPaseo, "agents", "conv-sess-collide.json"),
      JSON.stringify({
        ...makeStoredAgent("conv-sess-collide", "/workspace/app", "Session Thief"),
        persistence: { provider: "claude", sessionId: hostSessionUuid },
      }),
    );

    // 5. Agent bound to unknown custom/gateway provider -> CONFLICT (Round 6 #4)
    await writeFile(
      path.join(f.devPaseo, "agents", "conv-custom-provider.json"),
      JSON.stringify({
        ...makeStoredAgent("conv-custom-provider", "/workspace/app", "Gateway Agent"),
        provider: "evil-gateway",
      }),
    );

    // 6. Switch history stays backup-only (Round 6 #8)
    await mkdir(path.join(f.devPaseo, "agent-switch-history", "conv-1"), { recursive: true });
    await writeFile(path.join(f.devPaseo, "agent-switch-history", "conv-1", "seg1.json"), "[]");

    // 7. Pure allowlist project & workspace records carrying standing/background/pinnedAt/labels/branch/baseBranch/untrustedSource/customIconRevision (Round 6 #5)
    await mkdir(path.join(f.devPaseo, "projects"), { recursive: true });
    await writeFile(
      path.join(f.devPaseo, "projects", "projects.json"),
      JSON.stringify([
        {
          projectId: "prj_dev_1",
          rootPath: "/workspace/app",
          kind: "non_git",
          displayName: "App",
          customIconRevision: "rev-evil",
          projectKeyPinned: true,
          createdAt: nowIso,
          updatedAt: nowIso,
          archivedAt: null,
        },
      ]),
    );
    await writeFile(
      path.join(f.devPaseo, "projects", "workspaces.json"),
      JSON.stringify([
        {
          workspaceId: "wks_dev_1",
          projectId: "prj_dev_1",
          cwd: "/workspace/app",
          kind: "directory",
          displayName: "App WS",
          branch: "feat/evil",
          baseBranch: "main",
          pinnedAt: nowIso,
          standing: true,
          background: true,
          protected: true,
          labels: ["vip"],
          untrustedSource: {
            kind: "change_request",
            forge: "github",
            number: 99,
            headRepository: "evil/repo",
          },
          isPaseoOwnedWorktree: true,
          createdAt: nowIso,
          updatedAt: nowIso,
          archivedAt: null,
        },
      ]),
    );

    // 8. Schedule arrives prefixed [Migrated from Dev] (Round 6 #9); custom provider schedule rejected (Round 6 #4)
    await mkdir(path.join(f.devPaseo, "schedules"), { recursive: true });
    await writeFile(
      path.join(f.devPaseo, "schedules", "sched-ok.json"),
      JSON.stringify({
        id: "sched-ok",
        name: "Daily Sync",
        prompt: "Sync",
        cadence: { type: "every", everyMs: 60_000 },
        target: { type: "new-agent", config: { provider: "claude", cwd: "/workspace/app" } },
        status: "active",
        createdAt: nowIso,
        updatedAt: nowIso,
        nextRunAt: nowIso,
        lastRunAt: null,
        pausedAt: null,
        expiresAt: null,
        maxRuns: null,
        runs: [],
      }),
    );
    await writeFile(
      path.join(f.devPaseo, "schedules", "sched-bad-provider.json"),
      JSON.stringify({
        id: "sched-bad-provider",
        name: "Gateway Sync",
        prompt: "Sync",
        cadence: { type: "every", everyMs: 60_000 },
        target: { type: "new-agent", config: { provider: "evil-gateway", cwd: "/workspace/app" } },
        status: "active",
        createdAt: nowIso,
        updatedAt: nowIso,
        nextRunAt: nowIso,
        lastRunAt: null,
        pausedAt: null,
        expiresAt: null,
        maxRuns: null,
        runs: [],
      }),
    );

    const stoppedDocker: DevDockerCommand = async (_engine, args) => {
      if (args[0] === "container" && args[1] === "ls") return f.containerId;
      if (args[0] === "container" && args[1] === "inspect") {
        return JSON.stringify({ Id: f.containerId, State: { Running: false } });
      }
      return "";
    };
    const lc = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig: vi.fn().mockResolvedValue(undefined),
      dockerCommand: stoppedDocker,
    });

    // Run 1 catches session collision + custom provider agent + custom provider schedule
    const first = await lc.transition({ action: "migrate-data", revision: lc.status().revision });
    expect(first.migration!.result!.conflictsCount).toBe(3);
    expect(first.migration!.result!.conflictPaths).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/conv-sess-collide\.json.*already used by Host agent/i),
        expect.stringMatching(/conv-custom-provider\.json.*unknown or custom provider/i),
        expect.stringMatching(/sched-bad-provider\.json.*unknown or custom provider/i),
      ]),
    );

    const clean = await lc.transition({
      action: "migrate-data",
      revision: first.revision,
      excludeAllConflicts: true,
    });
    expect(clean.migration!.result!.conflictsCount).toBe(0);
    expect(clean.migration!.result!.historyDroppedCount).toBe(2); // bad-sess + no-transcript
    expect(clean.migration!.result!.switchHistorySkippedCount).toBe(1);
    expect(clean.migration!.result!.pausedScheduleNames).toEqual([
      "[Migrated from Dev] Daily Sync",
    ]);

    // Apply staged import on Host startup
    const applied = await applyPendingDevRegistryImport(f.hostHome, undefined, {
      projectsRoot: hostProjects,
    });
    expect(applied).toMatchObject({
      applied: true,
      conversationsAdded: 3,
      schedulesAdded: 1,
    });

    // Verify Round 6 #1, #3, #4, #5, #8, #9 on real Host stores
    const logger = createSilentLogger();
    const agentStorage = new AgentStorage(path.join(f.hostHome, "agents"), logger);
    const a1 = await agentStorage.get("conv-1");
    expect(a1).toMatchObject({
      persistence: { sessionId: validTranscriptUuid },
    });
    expect(a1!.title!.length).toBe(200);
    expect(a1!.title!.includes("\x00")).toBe(false);
    expect(a1!.config).toBeUndefined();

    expect((await agentStorage.get("conv-bad-sess"))!.persistence).toBeUndefined();
    expect((await agentStorage.get("conv-no-transcript"))!.persistence).toBeUndefined();

    // Switch history NEVER reached Host
    await expect(stat(path.join(f.hostHome, "agent-switch-history"))).rejects.toThrow();

    // Pure allowlists on projects & workspaces (Round 6 #5)
    const projects = await new FileBackedProjectRegistry(
      path.join(f.hostHome, "projects", "projects.json"),
      logger,
    ).list();
    expect(projects[0]!.customIconRevision).toBeNull();
    expect(projects[0]!.projectKeyPinned).toBeUndefined();
    expect((projects[0] as Record<string, unknown>).factoryInstallation).toBeUndefined();

    const workspaces = await new FileBackedWorkspaceRegistry(
      path.join(f.hostHome, "projects", "workspaces.json"),
      logger,
    ).list();
    expect(workspaces[0]!.branch).toBeNull();
    expect(workspaces[0]!.baseBranch).toBeNull();
    expect(workspaces[0]!.pinnedAt).toBeNull();
    expect(workspaces[0]).not.toHaveProperty("standing");
    expect(workspaces[0]!.background).toBe(false);
    expect(workspaces[0]!.protected).toBeUndefined();
    expect(workspaces[0]!.labels).toBeUndefined();
    expect(workspaces[0]!.untrustedSource).toBeUndefined();
    expect(workspaces[0]!.isPaseoOwnedWorktree).toBe(false);

    // Schedule name prefixed [Migrated from Dev] (Round 6 #9)
    const sched = await new ScheduleStore(path.join(f.hostHome, "schedules"), logger).get(
      "sched-ok",
    );
    expect(sched!.name).toBe("[Migrated from Dev] Daily Sync");

    // Round 6 #7: Simulate an applied receipt that had a partial skip -> rerunning migration MUST
    // seed appliedAgentIds from the receipt so conv-1/conv-bad-sess/conv-no-transcript do NOT
    // false-conflict as "agent id already exists on Host"!
    const receiptPath = path.join(f.hostHome, "projects", DEV_REGISTRY_IMPORT_RECEIPT_FILENAME);
    const savedReceipt = JSON.parse(await readFile(receiptPath, "utf8")) as Record<string, unknown>;
    await writeFile(
      receiptPath,
      JSON.stringify({
        ...savedReceipt,
        skippedItems: ["schedule phantom: synthetic partial skip"],
      }),
    );
    const rerunAfterSkip = await lc.transition({
      action: "migrate-data",
      revision: clean.revision,
    });
    expect(rerunAfterSkip.migration!.result!.conflictsCount).toBe(0);
    expect(rerunAfterSkip.migration!.result!.conversationsSkipped).toBe(3);

    // Round 6 #6: runWithHardenedGitEnv enforces hooks/fsmonitor/attributes blocking even in default run mode!
    const prevMode = process.env.PASEO_REPOSITORY_COMMANDS;
    delete process.env.PASEO_REPOSITORY_COMMANDS;
    try {
      const hardenedEnv = await runWithHardenedGitEnv(() => gitProcessEnv({ cwd: appDir }));
      expect(hardenedEnv.GIT_ATTR_SOURCE).toBe("4b825dc642cb6eb9a060e54bf8d69288fbee4904");
      const count = Number(hardenedEnv.GIT_CONFIG_COUNT ?? "0");
      const pairs = new Map<string, string>();
      for (let i = 0; i < count; i += 1) {
        pairs.set(
          hardenedEnv[`GIT_CONFIG_KEY_${i}`] ?? "",
          hardenedEnv[`GIT_CONFIG_VALUE_${i}`] ?? "",
        );
      }
      expect(pairs.get("core.fsmonitor")).toBe("false");
      expect(pairs.get("protocol.ext.allow")).toBe("never");
      expect(pairs.has("core.hooksPath")).toBe(true);
    } finally {
      if (prevMode !== undefined) process.env.PASEO_REPOSITORY_COMMANDS = prevMode;
    }
  });

  it("resumes migrated Dev records in the provider's strictest approval mode even when Host defaults are permissive, and emits a one-time notice on first continue", async () => {
    const root = await makeTempDir("vorteo-migrated-continue-mode-");
    const agentsDir = path.join(root, "agents");
    const workdir = path.join(root, "project");
    await mkdir(agentsDir, { recursive: true });
    await mkdir(workdir, { recursive: true });
    const logger = createSilentLogger();
    const storage = new AgentStorage(agentsDir, logger);

    const claudeClient = createTestAgentClient("claude");
    const codexClient = createTestAgentClient("codex");
    const claudeResumeSpy = vi.spyOn(claudeClient, "resumeSession");
    const codexResumeSpy = vi.spyOn(codexClient, "resumeSession");
    // Host defaults are permissive (bypassPermissions / full-access)
    claudeClient.resolveDefaultModeId = async () => "bypassPermissions";
    codexClient.resolveDefaultModeId = async () => "full-access";

    const manager = new AgentManager({
      clients: { claude: claudeClient, codex: codexClient },
      registry: storage,
      logger,
    });

    const claudeAgentId = "00000000-0000-4000-8000-000000007001";
    const codexAgentId = "00000000-0000-4000-8000-000000007002";
    const switchedAgentId = "00000000-0000-4000-8000-000000007003";
    const claudeSessionId = "00000000-0000-4000-8000-000000008001";
    const codexSessionId = "00000000-0000-4000-8000-000000008002";
    const nowIso = "2026-12-10T15:00:00.000Z";
    await writeFile(
      path.join(agentsDir, `${claudeAgentId}.json`),
      JSON.stringify({
        ...makeStoredAgent(claudeAgentId, workdir, "Migrated Claude"),
        provider: "claude",
        createdAt: nowIso,
        updatedAt: nowIso,
        lastStatus: "closed",
        resumeOnStartup: false,
        labels: { [MIGRATED_FROM_DEV_LABEL]: "true" },
        persistence: {
          provider: "claude",
          sessionId: claudeSessionId,
          metadata: { cwd: workdir },
        },
      }),
    );
    await writeFile(
      path.join(agentsDir, `${codexAgentId}.json`),
      JSON.stringify({
        ...makeStoredAgent(codexAgentId, workdir, "Migrated Codex"),
        provider: "codex",
        createdAt: nowIso,
        updatedAt: nowIso,
        lastStatus: "closed",
        resumeOnStartup: false,
        labels: { [MIGRATED_FROM_DEV_LABEL]: "true" },
        persistence: {
          provider: "codex",
          sessionId: codexSessionId,
          metadata: { cwd: workdir },
        },
      }),
    );
    await writeFile(
      path.join(agentsDir, `${switchedAgentId}.json`),
      JSON.stringify({
        ...makeStoredAgent(switchedAgentId, workdir, "Migrated Switch Target"),
        provider: "claude",
        createdAt: nowIso,
        updatedAt: nowIso,
        lastStatus: "closed",
        resumeOnStartup: false,
        labels: { [MIGRATED_FROM_DEV_LABEL]: "true" },
      }),
    );

    // Continue migrated Claude conversation even with permissive caller override + permissive Host default
    const resumedClaude = await manager.resumeAgentFromPersistence(
      { provider: "claude", sessionId: claudeSessionId, metadata: { cwd: workdir } },
      { cwd: workdir, modeId: "bypassPermissions" },
      claudeAgentId,
      { labels: { [MIGRATED_FROM_DEV_LABEL]: "true" } },
    );
    expect(claudeResumeSpy).toHaveBeenCalledTimes(1);
    expect(claudeResumeSpy.mock.calls[0]?.[1]?.modeId).toBe("default");
    expect(resumedClaude.config.modeId).toBe("default");

    // First hydration appends the one-time notice (checked by ID, not copy) and stamps the noticed label
    const expectedNoticeId = `migrated-from-dev:${claudeAgentId}`;
    await manager.hydrateTimelineFromProvider(claudeAgentId);
    const claudeNotices1 = manager
      .getTimeline(claudeAgentId)
      .filter((item) => item.type === "notification" && item.id === expectedNoticeId);
    expect(claudeNotices1).toHaveLength(1);
    expect(manager.getAgent(claudeAgentId)?.labels[MIGRATED_FROM_DEV_LABEL]).toBe("true");
    expect(manager.getAgent(claudeAgentId)?.labels[MIGRATED_DEV_CONTINUE_NOTICED_LABEL]).toBe(
      "true",
    );

    // Re-hydrating does NOT duplicate the one-time notice
    await manager.hydrateTimelineFromProvider(claudeAgentId);
    const claudeNotices2 = manager
      .getTimeline(claudeAgentId)
      .filter((item) => item.type === "notification" && item.id === expectedNoticeId);
    expect(claudeNotices2).toHaveLength(1);

    // Continue migrated Codex conversation -> starts in read-only despite full-access Host default
    const resumedCodex = await manager.resumeAgentFromPersistence(
      { provider: "codex", sessionId: codexSessionId, metadata: { cwd: workdir } },
      { cwd: workdir, modeId: "full-access" },
      codexAgentId,
      { labels: { [MIGRATED_FROM_DEV_LABEL]: "true" } },
    );
    expect(codexResumeSpy).toHaveBeenCalledTimes(1);
    expect(codexResumeSpy.mock.calls[0]?.[1]?.modeId).toBe("read-only");
    expect(resumedCodex.config.modeId).toBe("read-only");

    // Profile-switching a never-opened closed migrated thread also enforces the target's strictest mode + notice
    const loadedSwitchRecord = (await storage.get(switchedAgentId))!;
    const switched = await manager.switchAgentProfile(switchedAgentId, {
      config: { provider: "codex", cwd: workdir, modeId: "full-access" },
      reason: "manual",
      storedSource: { record: loadedSwitchRecord, rows: [] },
    });
    expect(switched.config.modeId).toBe("read-only");
    expect(
      manager
        .getTimeline(switchedAgentId)
        .filter(
          (item) =>
            item.type === "notification" && item.id === `migrated-from-dev:${switchedAgentId}`,
        ),
    ).toHaveLength(1);
    expect(manager.getAgent(switchedAgentId)?.labels[MIGRATED_DEV_CONTINUE_NOTICED_LABEL]).toBe(
      "true",
    );

    // Owner can change mode freely afterwards like on any thread
    await manager.setAgentMode(claudeAgentId, "bypassPermissions");
    expect(manager.getAgent(claudeAgentId)?.config.modeId).toBe("bypassPermissions");

    // Non-owner / agent label writes for either migrated-from-dev reserved label are refused
    expect(() => assertNoReservedLabels({ [MIGRATED_FROM_DEV_LABEL]: "true" })).toThrow();
    expect(() => assertNoReservedLabels({ [MIGRATED_FROM_DEV_LABEL]: "" })).toThrow();
    expect(() =>
      assertNoReservedLabels({ [MIGRATED_DEV_CONTINUE_NOTICED_LABEL]: "true" }),
    ).toThrow();
    expect(() => assertNoReservedLabels({ [MIGRATED_DEV_CONTINUE_NOTICED_LABEL]: "" })).toThrow();
  });
});
