import { DevEnvironmentChangeSchema } from "@getpaseo/protocol/dev-environment";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DevDockerCommand } from "./dev-environment-docker.js";
import { createDevEnvironmentLifecycle } from "./dev-environment-lifecycle.js";
import { readDevEnvironmentRecord } from "./dev-environment-state.js";
import { inspectLegacyDevData, migrateLegacyDevData, remapContainerCwd } from "./dev-migration.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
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

    // 1. Inert valid payloads
    await writeFile(
      path.join(devPaseo, "agents", "agent-new.json"),
      JSON.stringify(makeStoredAgent("agent-new", "/workspace/mira", "Mira Dev Thread")),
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
    await writeFile(path.join(devPaseo, "agent-journals", "agent-new.json"), '{"entries":[]}');
    await writeFile(path.join(devPaseo, "uploads", "u1", "shot.txt"), "frame-data");
    await writeFile(
      path.join(devHome, ".claude", "projects", "demo", "session.jsonl"),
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
    expect(first.result.conversationsSkipped).toBe(1);
    expect(first.result.conflictsCount).toBe(1);
    expect(first.result.conflictPaths).toEqual(["agents/agent-conflict.json"]);
    expect(first.result.cwdRemapped).toBe(1);
    expect(first.result.providerFilesMigrated).toBe(2);
    expect(first.result.symlinksRejected).toBe(2);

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

    // Reconcile conflict (remove stale Dev duplicate), re-run migration -> 0 copied, 0 conflicts!
    await rm(path.join(devPaseo, "agents", "agent-conflict.json"));
    const second = await migrateLegacyDevData({
      source,
      hostPaseoHome: hostPaseo,
      hostOsHome,
      stateDir,
      backupBaseDir: backupBase,
      hostProjectsRoot: hostProjects,
    });
    expect(second.result.filesCopied).toBe(0);
    expect(second.result.conflictsCount).toBe(0);
    expect(second.result.conversationsSkipped).toBe(1);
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

  it("enforces fail-closed conversion order, restores legacy service on worker health failure, and succeeds cleanly on retry", async () => {
    const f = await setupLifecycleFixture();
    const dockerState = {
      present: true,
      running: true,
      hasWorkerBin: false,
      failRecoveryImage: false,
      failDoctor: false,
    };
    const dockerCalls: string[][] = [];
    const dockerCommand: DevDockerCommand = async (_engine, args) => {
      dockerCalls.push(args);
      if (args[0] === "container" && args[1] === "ls")
        return dockerState.present ? f.containerId : "";
      if (args[0] === "container" && args[1] === "inspect") {
        return JSON.stringify({
          Id: f.containerId,
          State: { Running: dockerState.running },
          Config: { Labels: {} },
        });
      }
      if (
        args[0] === "exec" &&
        args.includes("command -v vorteo-worker || command -v vorteo-node")
      ) {
        return dockerState.hasWorkerBin ? "/usr/local/bin/vorteo-worker" : "";
      }
      if (args[0] === "container" && args[1] === "commit") {
        if (dockerState.failRecoveryImage) throw new Error("disk full");
        return f.recoveryDigest;
      }
      if (args[0] === "exec" && args.includes("doctor")) {
        if (dockerState.failDoctor) throw new Error("worker unhealthy");
        return "vorteo-node doctor: OK";
      }
      return "";
    };

    const activateConfig = vi.fn().mockResolvedValue(undefined);
    const lifecycle = createDevEnvironmentLifecycle({
      configFile: f.configFile,
      setupFile: f.setupFile,
      hostOsHome: f.hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig,
      dockerCommand,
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

    // 2. Inspect + migrate data cleanly
    const inspected = await lifecycle.transition({
      action: "inspect-migration",
      revision: lifecycle.status().revision,
    });
    const migrated = await lifecycle.transition({
      action: "migrate-data",
      revision: inspected.revision,
    });
    expect(migrated.migration?.result?.conversationsMigrated).toBe(1);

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
    // Re-migrate to pick up late thread
    const remigrated = await lifecycle.transition({
      action: "migrate-data",
      revision: lifecycle.status().revision,
    });
    expect(remigrated.migration?.result?.conversationsMigrated).toBe(1);

    // 4. Refuses conversion when container is missing (identify returns null)
    dockerState.present = false;
    await expect(
      lifecycle.transition({
        action: "convert-to-node",
        revision: remigrated.revision,
        confirmConvert: true,
        nodeProfile: "scoped-user",
      }),
    ).rejects.toThrow(/No registered Dev container was found/i);
    expect(lifecycle.status().state).toBe("active");
    dockerState.present = true;

    // 5. Refuses conversion when worker binary is absent — NEVER stops legacy paseo!
    dockerCalls.length = 0;
    await expect(
      lifecycle.transition({
        action: "convert-to-node",
        revision: lifecycle.status().revision,
        confirmConvert: true,
        nodeProfile: "scoped-user",
      }),
    ).rejects.toThrow(/Worker binary not installed/i);
    expect(dockerCalls.some((c) => c.includes("supervisorctl") && c.includes("stop"))).toBe(false);
    expect(lifecycle.status().state).toBe("active");
    dockerState.hasWorkerBin = true;

    // 6. Refuses conversion when recovery image capture fails — NEVER stops legacy paseo!
    dockerCalls.length = 0;
    dockerState.failRecoveryImage = true;
    await expect(
      lifecycle.transition({
        action: "convert-to-node",
        revision: lifecycle.status().revision,
        confirmConvert: true,
        nodeProfile: "scoped-user",
      }),
    ).rejects.toThrow();
    expect(dockerCalls.some((c) => c.includes("supervisorctl") && c.includes("stop"))).toBe(false);
    expect(lifecycle.status().state).toBe("active");
    dockerState.failRecoveryImage = false;

    // 7. Worker health check failure restores legacy paseo, preserves recoveryImageId, stays retryable!
    dockerCalls.length = 0;
    dockerState.failDoctor = true;
    await expect(
      lifecycle.transition({
        action: "convert-to-node",
        revision: lifecycle.status().revision,
        confirmConvert: true,
        nodeProfile: "scoped-user",
      }),
    ).rejects.toThrow(/restored legacy Dev service/i);
    expect(lifecycle.status().state).toBe("active");
    expect(lifecycle.status().recoveryImageId).toBe(f.recoveryDigest);
    expect(dockerCalls.some((c) => c.includes("supervisorctl") && c.includes("start"))).toBe(true);
    // Recovery image commit MUST precede supervisorctl stop!
    const commitIdx = dockerCalls.findIndex((c) => c[0] === "container" && c[1] === "commit");
    const stopIdx = dockerCalls.findIndex((c) => c.includes("supervisorctl") && c.includes("stop"));
    expect(commitIdx).toBeGreaterThanOrEqual(0);
    expect(stopIdx).toBeGreaterThan(commitIdx);

    // 8. Retry once worker health passes -> transitions cleanly to converted with workerHealthVerified!
    dockerState.failDoctor = false;
    const converted = await lifecycle.transition({
      action: "convert-to-node",
      revision: lifecycle.status().revision,
      confirmConvert: true,
      nodeProfile: "scoped-user",
    });
    expect(converted.state).toBe("converted");
    expect(converted.recoveryImageId).toBe(f.recoveryDigest);
    expect(converted.migration?.stage).toBe("converted");
    expect(converted.migration?.workerHealthVerified).toBe(true);
    expect(converted.migration?.nodeInstalledInContainer).toBe(true);
    expect(converted.migration?.nodeBootstrapCommand).toContain(
      "scripts/vorteo-node/install-node.sh",
    );
    expect(converted.migration?.nodeBootstrapCommand).toContain("--roots /workspace,/home/paseo");
    expect(readDevEnvironmentRecord(f.stateDir, f.installId)?.state).toBe("converted");
  });
});
