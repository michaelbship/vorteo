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
import { createDevEnvironmentLifecycle } from "./dev-environment-lifecycle.js";
import { readDevEnvironmentRecord } from "./dev-environment-state.js";
import { inspectLegacyDevData, migrateLegacyDevData } from "./dev-migration.js";
import type { DevDockerCommand } from "./dev-environment-docker.js";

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

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("Legacy Dev container migration", () => {
  it("validates confirmConvert requirement in DevEnvironmentChangeSchema", () => {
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
  });

  it("inspects, migrates with no-clobber + cwd remapping, rejects symlinks, excludes secrets, and is idempotent", async () => {
    const root = await makeTempDir("vorteo-dev-migrate-");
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
    await mkdir(path.join(devPaseo, "creations"), { recursive: true });
    await mkdir(path.join(devPaseo, "schedules"), { recursive: true });
    await mkdir(path.join(devHome, ".claude", "projects", "demo"), { recursive: true });
    await mkdir(path.join(hostPaseo, "agents"), { recursive: true });
    await mkdir(hostOsHome, { recursive: true });
    await mkdir(hostProjects, { recursive: true });
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    await writeFile(outsideSecret, "TOP-SECRET-HOST-DATA");

    // 1. Two Dev conversations: one new (/workspace/mira), one colliding with an existing Host conversation
    await writeFile(
      path.join(devPaseo, "agents", "agent-new.json"),
      JSON.stringify(makeStoredAgent("agent-new", "/workspace/mira", "Mira Dev Thread")),
    );
    await writeFile(
      path.join(devPaseo, "agents", "agent-existing.json"),
      JSON.stringify(makeStoredAgent("agent-existing", "/workspace/old", "Dev Stale Copy")),
    );
    await writeFile(
      path.join(hostPaseo, "agents", "agent-existing.json"),
      JSON.stringify(
        makeStoredAgent("agent-existing", "/Users/host/existing", "Host Authoritative"),
      ),
    );

    // 2. Journal, upload, creation, schedule, and Claude transcript
    await writeFile(path.join(devPaseo, "agent-journals", "agent-new.json"), '{"entries":[]}');
    await writeFile(path.join(devPaseo, "uploads", "u1", "shot.txt"), "frame-data");
    await writeFile(path.join(devPaseo, "creations", "c1.json"), '{"id":"c1"}');
    await writeFile(path.join(devPaseo, "schedules", "s1.json"), '{"id":"s1"}');
    await writeFile(
      path.join(devHome, ".claude", "projects", "demo", "session.jsonl"),
      '{"type":"user"}\n',
    );

    // 3. Host-only Dev secrets that must NEVER be copied to Host
    await writeFile(path.join(devPaseo, "local-credential"), "dev-secret-cred");
    await writeFile(path.join(devPaseo, "server-id"), "srv_dev_old");
    await writeFile(path.join(hostPaseo, "server-id"), "srv_host_real");

    // 4. Symlink traps inside untrusted Dev container home
    await symlink(outsideSecret, path.join(devPaseo, "uploads", "u1", "evil-link.txt"));
    await symlink(outsideSecret, path.join(devPaseo, "agents", "evil-agent.json"));

    const source = { kind: "bind-mount" as const, devHome, devPaseoHome: devPaseo };

    // Inspect first
    const inv = await inspectLegacyDevData({ source, hostPaseoHome: hostPaseo });
    expect(inv.sourceKind).toBe("bind-mount");
    expect(inv.conversations).toBe(2);
    expect(inv.newConversations).toBe(1);
    expect(inv.alreadyOnHostConversations).toBe(1);
    expect(inv.journals).toBe(1);
    expect(inv.uploads).toBe(1);
    expect(inv.creations).toBe(1);
    expect(inv.schedules).toBe(1);
    expect(inv.providerFiles).toBe(1);
    expect(inv.symlinksSkipped).toBe(2);

    // Migrate data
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
    expect(first.result.cwdRemapped).toBe(1);
    expect(first.result.journalsMigrated).toBe(1);
    expect(first.result.uploadsMigrated).toBe(1);
    expect(first.result.creationsMigrated).toBe(1);
    expect(first.result.schedulesMigrated).toBe(1);
    expect(first.result.providerFilesMigrated).toBe(1);
    expect(first.result.symlinksRejected).toBe(2);

    // Verify migrated conversation has remapped cwd and metadata labels
    const migratedAgent = JSON.parse(
      await readFile(path.join(hostPaseo, "agents", "agent-new.json"), "utf8"),
    ) as { cwd: string; labels: Record<string, string> };
    expect(migratedAgent.cwd).toBe(path.join(hostProjects, "mira"));
    expect(migratedAgent.labels["vorteo.migrated-from"]).toBe("legacy-dev-container");
    expect(migratedAgent.labels["vorteo.legacy-cwd"]).toBe("/workspace/mira");

    // Verify existing Host conversation & identity secrets were NEVER overwritten
    const preservedHost = JSON.parse(
      await readFile(path.join(hostPaseo, "agents", "agent-existing.json"), "utf8"),
    ) as { title: string };
    expect(preservedHost.title).toBe("Host Authoritative");
    expect(await readFile(path.join(hostPaseo, "server-id"), "utf8")).toBe("srv_host_real");
    await expect(readFile(path.join(hostPaseo, "local-credential"))).rejects.toThrow();

    // Verify symlink traps were NOT copied
    await expect(
      readFile(path.join(hostPaseo, "uploads", "u1", "evil-link.txt")),
    ).rejects.toThrow();
    await expect(readFile(path.join(hostPaseo, "agents", "evil-agent.json"))).rejects.toThrow();

    // Verify provider transcript migrated and receipt written
    expect(
      await readFile(path.join(hostOsHome, ".claude", "projects", "demo", "session.jsonl"), "utf8"),
    ).toContain('"user"');
    const receipt = JSON.parse(await readFile(first.receiptPath, "utf8")) as {
      result: { conversationsMigrated: number };
    };
    expect(receipt.result.conversationsMigrated).toBe(1);

    // Idempotent second run copies 0 files and skips all existing
    const second = await migrateLegacyDevData({
      source,
      hostPaseoHome: hostPaseo,
      hostOsHome,
      stateDir,
      backupBaseDir: backupBase,
      hostProjectsRoot: hostProjects,
    });
    expect(second.result.filesCopied).toBe(0);
    expect(second.result.conversationsMigrated).toBe(0);
    expect(second.result.conversationsSkipped).toBe(2);
  });

  it("steps through inspect -> migrate -> convert-to-node via DevEnvironmentLifecycle and suppresses legacy Dev", async () => {
    const root = await makeTempDir("vorteo-dev-lifecycle-convert-");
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

    const config = {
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
      },
      deployment: {
        installRoot: root,
        sourceDirectory: path.join(root, "source"),
        hostHome,
        containerHome: devHome,
      },
    };
    await writeFile(configFile, JSON.stringify(config), { mode: 0o600 });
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

    const dockerCalls: string[][] = [];
    const dockerCommand: DevDockerCommand = async (_engine, args) => {
      dockerCalls.push(args);
      if (args[0] === "container" && args[1] === "ls") return containerId;
      if (args[0] === "container" && args[1] === "inspect") {
        return JSON.stringify({
          Id: containerId,
          State: { Running: true },
          Config: { Labels: {} },
        });
      }
      if (args[0] === "exec" && args.includes("which")) return "/usr/local/bin/vorteo-node";
      if (args[0] === "container" && args[1] === "commit") return recoveryDigest;
      return "";
    };

    const activateConfig = vi.fn().mockResolvedValue(undefined);
    const lifecycle = createDevEnvironmentLifecycle({
      configFile,
      setupFile,
      hostOsHome,
      assertIdle: vi.fn().mockResolvedValue(undefined),
      activateConfig,
      dockerCommand,
    });

    // Step 1: inspect-migration
    const inspected = await lifecycle.transition({
      action: "inspect-migration",
      revision: lifecycle.status().revision,
    });
    expect(inspected.state).toBe("active");
    expect(inspected.migration?.stage).toBe("inspected");
    expect(inspected.migration?.inventory?.newConversations).toBe(1);

    // Step 2: migrate-data
    const migrated = await lifecycle.transition({
      action: "migrate-data",
      revision: inspected.revision,
    });
    expect(migrated.state).toBe("active");
    expect(migrated.migration?.stage).toBe("migrated");
    expect(migrated.migration?.result?.conversationsMigrated).toBe(1);

    // Step 3: convert-to-node
    const converted = await lifecycle.transition({
      action: "convert-to-node",
      revision: migrated.revision,
      confirmConvert: true,
      nodeProfile: "scoped-user",
    });
    expect(converted.state).toBe("converted");
    expect(converted.recoveryImageId).toBe(recoveryDigest);
    expect(converted.migration?.stage).toBe("converted");
    expect(converted.migration?.nodeInstalledInContainer).toBe(true);
    expect(converted.migration?.nodeProfile).toBe("scoped-user");
    expect(converted.migration?.nodeBootstrapCommand).toContain("install-node.sh");
    expect(dockerCalls.some((c) => c.includes("supervisorctl") && c.includes("stop"))).toBe(true);
    expect(dockerCalls.some((c) => c.includes("vorteo-node") && c.includes("init"))).toBe(true);

    // readDevEnvironmentRecord suppresses legacy Dev participation once converted!
    const suppressed = readDevEnvironmentRecord(stateDir, installId);
    expect(suppressed?.state).toBe("converted");
  });
});
