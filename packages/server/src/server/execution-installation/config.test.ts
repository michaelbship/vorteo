import { effectiveInstallationConfig } from "./effective-installation-config.js";
import { realpath } from "node:fs/promises";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  readInstallationConfig,
  hostLaunchdService,
  InstallationConfigSchema,
  InstallationDeploymentSchema,
  ContainerDaemonSchema,
  isPlainSystemdRoom,
  managedDev,
  roomConfigurationProblems,
  ROOM_REVIEWED_SETTINGS,
  claudeHostRefreshEnabled,
  daemonTargets,
  remoteAccess,
  codexHostRefreshEnabled,
  type InstallationConfig,
} from "./config.js";
import { managedServices } from "./service-control.js";
import { installationAgentPrincipal } from "./agent-principal.js";
import { hostChatsProblem } from "./container-runtime.js";
import { roomReviewedExecutor, RoomMaintenanceRefusedError } from "./room-maintenance.js";
import type { RestartExecutor } from "./restarts.js";
import { createHash } from "node:crypto";
import { createDevEnvironmentManagement } from "./dev-environment-management.js";

const SYSTEMD_SERVICE = {
  kind: "systemd-user",
  uid: 1000,
  unit: "local.vorteo.fixture.host.service",
};

test("private operational telemetry is off by default and accepts only an explicit true opt-in", () => {
  const source = config({ launchdService: "gui/501/local.vorteo.fixture.host" });
  expect(InstallationConfigSchema.parse(source).operationalTelemetryEnabled).toBeUndefined();
  const enabled = InstallationConfigSchema.parse({ ...source, operationalTelemetryEnabled: true });
  expect(enabled.operationalTelemetryEnabled).toBe(true);
  expect(Object.hasOwn(enabled.public, "operationalTelemetryEnabled")).toBe(false);
  for (const invalid of [false, "true", 1, null])
    expect(
      InstallationConfigSchema.safeParse({ ...source, operationalTelemetryEnabled: invalid })
        .success,
    ).toBe(false);
});

test("restart hold deadline policy defaults to auto and retains explicit ask", () => {
  const source = config({ launchdService: "gui/501/local.vorteo.fixture.host" });
  expect(InstallationConfigSchema.parse(source).restartHoldAfterDeadline ?? "auto").toBe("auto");
  for (const policy of ["auto", "ask"])
    expect(
      InstallationConfigSchema.parse({ ...source, restartHoldAfterDeadline: policy })
        .restartHoldAfterDeadline,
    ).toBe(policy);
  expect(
    InstallationConfigSchema.safeParse({ ...source, restartHoldAfterDeadline: "force" }).success,
  ).toBe(false);
});

function config(host: Record<string, unknown>) {
  return {
    public: {
      version: 1,
      installationId: "00000000-0000-4000-8000-000000000001",
      origin: "https://example.test",
      environments: [
        { kind: "host", serverId: "host", endpoint: "localhost:1", useTls: false },
        { kind: "container", serverId: "dev", endpoint: "localhost:2", useTls: false },
      ],
    },
    listenPort: 4000,
    webDistDir: "/fixture/web",
    stateDir: "/fixture/state",
    ownerPasswordHash: "$2-fixture",
    hostAgentTokenHash: "a".repeat(64),
    containerAgentTokenHash: "b".repeat(64),
    host: { endpoint: "127.0.0.1:1", password: "host", ...host },
    container: { endpoint: "127.0.0.1:2", password: "container" },
  };
}

describe("Host service descriptor", () => {
  let directory: string;
  let file: string;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "installation-config-"));
    file = path.join(directory, "config.json");
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  async function read(host: Record<string, unknown>) {
    await writeFile(file, JSON.stringify(config(host)));
    return readInstallationConfig(file);
  }

  test("keeps existing launchd configurations unchanged", async () => {
    const parsed = await read({ launchdService: "gui/501/local.vorteo.fixture.host" });
    expect(parsed.host).toEqual({
      endpoint: "127.0.0.1:1",
      password: "host",
      launchdService: "gui/501/local.vorteo.fixture.host",
    });
  });

  test("requires exactly one service descriptor", async () => {
    await expect(read({})).rejects.toThrow();
    await expect(
      read({
        launchdService: "gui/501/local.vorteo.fixture.host",
        systemdService: SYSTEMD_SERVICE,
      }),
    ).rejects.toThrow();
  });

  test("refuses user units outside the installation namespace", async () => {
    for (const unit of [
      "local.vorteo.fixture.host",
      "local.vorteo.fixture@.service",
      "other.fixture.host.service",
    ])
      await expect(read({ systemdService: { ...SYSTEMD_SERVICE, unit } })).rejects.toThrow();
    await expect(
      read({ systemdService: { ...SYSTEMD_SERVICE, kind: "systemd-system" } }),
    ).rejects.toThrow();
  });

  test.runIf(process.platform !== "darwin")("accepts a systemd user unit off macOS", async () => {
    const parsed = await read({ systemdService: SYSTEMD_SERVICE });
    expect(parsed.host).toMatchObject({ systemdService: SYSTEMD_SERVICE });
  });

  test.runIf(process.platform === "darwin")("accepts only launchd on macOS", async () => {
    await expect(read({ systemdService: SYSTEMD_SERVICE })).rejects.toThrow(
      "macOS Host requires its launchd service",
    );
  });
});

test("launchd consumers preserve the configured service and refuse unwired systemd operations", () => {
  const launchdService = "gui/501/local.vorteo.fixture.host";
  expect(hostLaunchdService(InstallationConfigSchema.parse(config({ launchdService })))).toBe(
    launchdService,
  );
  const systemd = InstallationConfigSchema.parse(config({ systemdService: SYSTEMD_SERVICE }));
  expect(() => hostLaunchdService(systemd)).toThrow(
    "Host operations through systemd are not supported yet",
  );
});

describe("Host-owned Claude refresh", () => {
  test("is on by default and keeps the explicit opt-out", () => {
    const base = InstallationConfigSchema.parse(
      config({ launchdService: "gui/501/local.vorteo.fixture" }),
    );
    expect(claudeHostRefreshEnabled(base)).toBe(false);
    expect(claudeHostRefreshEnabled({ ...base, claudeHostRefresh: true })).toBe(true);
    expect(claudeHostRefreshEnabled({ ...base, claudeHostRefresh: false })).toBe(false);
  });
});

describe("Host-only, local-only and deployment configuration", () => {
  let directory: string;
  let file: string;
  const launchd = { launchdService: "gui/501/local.vorteo.fixture.host" };

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "installation-config-"));
    file = path.join(directory, "config.json");
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  async function read(value: Record<string, unknown>) {
    await writeFile(file, JSON.stringify(value));
    return readInstallationConfig(file);
  }

  function hostOnly(changes: Record<string, unknown> = {}) {
    const { container: _container, ...base } = config(launchd);
    return {
      ...base,
      public: { ...base.public, environments: [base.public.environments[0]] },
      ...changes,
    };
  }

  test("keeps an existing two-environment configuration exactly as written", async () => {
    const input = config(launchd);
    const parsed = await read(input);
    expect(parsed).toEqual(input);
    expect(daemonTargets(parsed)).toEqual(["host", "container-daemon"]);
    expect(remoteAccess(parsed)).toBe("tailscale");
  });

  test("ignoring Dev preserves the raw config for restore and refuses the previous environment's dispatch", async () => {
    const stateDir = await realpath(directory);
    const raw = await read({
      ...config(launchd),
      stateDir,
      deployment: {
        installRoot: "/fixture",
        sourceDirectory: "/fixture/source",
        containerDirectory: "/fixture/dev",
        containerHome: "/fixture/dev/home",
      },
    });
    expect(effectiveInstallationConfig(raw).config).toBe(raw);
    const marker = {
      version: 1,
      installationId: raw.public.installationId,
      environmentId: "dev",
      revision: "00000000-0000-4000-8000-000000000099",
      state: "ignored",
    };
    const record = path.join(stateDir, "dev-environment.json");
    await writeFile(record, JSON.stringify(marker), { mode: 0o600 });
    const effective = effectiveInstallationConfig(raw).config;
    expect(daemonTargets(effective)).toEqual(["host"]);
    expect(effective.container).toBeUndefined();
    expect(effective.deployment?.containerHome).toBeUndefined();
    expect(effective.host).toEqual(raw.host);
    expect(raw.container).toBeDefined();
    await writeFile(record, JSON.stringify({ ...marker, environmentId: "another-dev" }));
    expect(() => effectiveInstallationConfig(raw)).toThrow("does not match");
  });

  test("accepts a Host-only installation without a container", async () => {
    const parsed = await read(hostOnly());
    expect(parsed.container).toBeUndefined();
    expect(parsed.public.environments.map((item) => item.kind)).toEqual(["host"]);
    expect(daemonTargets(parsed)).toEqual(["host"]);
  });

  test("requires the container and its public environment together", async () => {
    await expect(
      read({ ...hostOnly(), container: { endpoint: "127.0.0.1:2", password: "container" } }),
    ).rejects.toThrow("public container environment");
    const { container: _container, ...withoutContainer } = config(launchd);
    await expect(read(withoutContainer)).rejects.toThrow("only the Host");
  });

  test("local-only access serves exactly http://localhost:<listenPort>", async () => {
    const local = (origin: string, changes: Record<string, unknown> = {}) =>
      hostOnly({
        public: { ...hostOnly().public, origin },
        access: { remote: "none" },
        ...changes,
      });
    expect(remoteAccess(await read(local("http://localhost:4000")))).toBe("none");
    await expect(read(local("http://127.0.0.1:4000"))).rejects.toThrow("localhost");
    await expect(read(local("https://example.test"))).rejects.toThrow("localhost");
    await expect(
      read(local("http://localhost:4000", { recoveryOrigin: "https://recovery.example.test" })),
    ).rejects.toThrow("recovery");
  });

  test("deployment paths are absolute and Dev settings need a container", async () => {
    const deployment = {
      installRoot: "/home/owner/vorteo",
      sourceDirectory: "/home/owner/vorteo/source",
      coordinator: {
        releaseLink: "/home/owner/vorteo/host/coordinator-current",
        service: { launchdService: "gui/501/local.vorteo.fixture.installation" },
      },
    };
    expect((await read(hostOnly({ deployment }))).deployment).toEqual(deployment);
    await expect(
      read(hostOnly({ deployment: { ...deployment, sourceDirectory: "vorteo/source" } })),
    ).rejects.toThrow();
    await expect(
      read(
        hostOnly({
          deployment: { ...deployment, containerDirectory: "/home/owner/vorteo/container" },
        }),
      ),
    ).rejects.toThrow("Dev container settings");
  });

  test("a gate route names an exact authority", async () => {
    const access = {
      remote: "none",
      gateRoute: { authority: "host.docker.internal:4000", listenAddress: "172.17.0.1" },
    };
    const input = config(launchd);
    const parsed = await read({
      ...input,
      public: { ...input.public, origin: "http://localhost:4000" },
      access,
    });
    expect(parsed.access).toEqual(access);
    await expect(
      read({ ...input, access: { remote: "tailscale", gateRoute: { authority: "http://gate" } } }),
    ).rejects.toThrow();
  });

  test("plain-systemd room runtime disables Docker maintenance settings and systemd system Host omits user-unit service control", async () => {
    const base = config(launchd);
    const roomConfig = await read({
      ...base,
      host: { ...base.host, chats: "refused" },
      container: { ...base.container, runtime: "room" },
    });
    expect(isPlainSystemdRoom(roomConfig.container)).toBe(true);
    expect(isPlainSystemdRoom(InstallationConfigSchema.parse(base).container)).toBe(false);

    const deployment = {
      installRoot: "/srv/vorteo",
      sourceDirectory: "/srv/vorteo/source",
      coordinator: {
        releaseLink: "/srv/vorteo/coordinator/current",
        service: { launchdService: "gui/501/local.vorteo.fixture.coordinator" },
      },
    };
    expect(
      managedServices(
        InstallationConfigSchema.parse({
          ...base,
          deployment,
          container: { ...base.container, runtime: "room" },
        }),
      ),
    ).toEqual({
      coordinator: deployment.coordinator.service,
      host: launchd,
    });

    const systemHost = InstallationConfigSchema.parse(
      config({
        systemdSystemService: { kind: "systemd-system", unit: "vorteo-core.service" },
      }),
    );
    expect(managedServices({ ...systemHost, deployment })).toBe(
      "Host runs as a systemd system unit managed outside Vorteo.",
    );

    await expect(
      read({
        ...base,
        host: { ...base.host, chats: "refused" },
        container: { ...base.container, runtime: "room" },
        deployment: { ...deployment, containerDirectory: "/srv/vorteo/container" },
      }),
    ).rejects.toThrow(
      "Settings not reviewed for a plain-systemd room: deployment.containerDirectory",
    );
  });

  test("a plain-systemd room offers no Dev environment management", async () => {
    const base = config(launchd);
    const roomConfig = await read({
      ...base,
      host: { ...base.host, chats: "refused" },
      container: { ...base.container, runtime: "room" },
    });
    // Adding or removing Dev drives Docker, which is off for a room; the route answers 404.
    expect(
      createDevEnvironmentManagement({
        config: roomConfig,
        configFile: "/nonexistent/installation.json",
        conflict: () => null,
        assertIdle() {},
      }),
    ).toBeUndefined();
  });

  test("a Host the coordinator says runs no chats must report so, or it is refused", async () => {
    const base = config(launchd);
    // The setting has one value; anything else is refused when the configuration loads.
    await expect(
      read({ ...base, host: { ...base.host, chats: "refused" } }),
    ).resolves.toBeDefined();
    await expect(read({ ...base, host: { ...base.host, chats: "Refused" } })).rejects.toThrow();
    const refused = { chats: "refused" as const };
    expect(hostChatsProblem(refused, true)).toBeNull();
    for (const reported of [undefined, false])
      expect(hostChatsProblem(refused, reported)).toContain("runs no chats");
    // Without the setting the Host runs chats as before, whatever it reports.
    expect(hostChatsProblem({}, undefined)).toBeNull();
    expect(hostChatsProblem({}, true)).toBeNull();
  });

  test("a room's core must be set to run no chats and must still renew Claude sign-ins", async () => {
    const base = config(launchd);
    const room = { ...base, container: { ...base.container, runtime: "room" } };
    const noChats = { ...base.host, chats: "refused" };
    // N1: one forgotten setting fails closed instead of leaving chats on in the core.
    await expect(read(room)).rejects.toThrow('requires host.chats: "refused"');
    await expect(read({ ...room, host: noChats })).resolves.toBeDefined();
    // N2: with no Host chats, only the coordinator renews a full sign-in Claude account.
    const claude = { ...room, host: noChats, claudeHostRefresh: true };
    for (const claudeCoordinatorRefresh of [undefined, false])
      await expect(read({ ...claude, claudeCoordinatorRefresh })).rejects.toThrow(
        "requires claudeCoordinatorRefresh: true",
      );
    await expect(read({ ...claude, claudeCoordinatorRefresh: true })).resolves.toBeDefined();
    // Not a room, with no Host chats: the same renewal rule; with Host chats, unchanged.
    await expect(read({ ...base, host: noChats, claudeHostRefresh: true })).rejects.toThrow(
      "requires claudeCoordinatorRefresh: true",
    );
    await expect(read({ ...base, claudeHostRefresh: true })).resolves.toBeDefined();
  });

  test("a room installation's executor holds only maintenance reviewed for a room", async () => {
    const runs: string[] = [];
    const given = {
      restart: async (target: string) => `restarted ${target}`,
      supervisorPlan: () => "a".repeat(64),
      supportsUpdate: () => true,
      installUpdate: async (job: { target: string }) => `installed ${job.target}`,
      // A maintenance entry point nobody has classified yet.
      futureMaintenance: async () => {
        runs.push("future");
        return "ran";
      },
    } as unknown as RestartExecutor;
    const base = config(launchd);
    expect(roomReviewedExecutor(base, given)).toBe(given);
    const room = roomReviewedExecutor(
      { container: { ...base.container!, runtime: "room" } },
      given,
    ) as RestartExecutor & Record<string, unknown>;
    expect(Object.keys(room).sort()).toEqual(["installUpdate", "restart", "supportsUpdate"]);
    expect(room.supervisorPlan).toBeUndefined();
    expect(room.futureMaintenance).toBeUndefined();
    expect(await room.restart("container-daemon")).toBe("restarted container-daemon");
    // Host maintenance stays for the Host and is refused for the room's target.
    expect(room.supportsUpdate!("host")).toBe(true);
    expect(room.supportsUpdate!("container-daemon")).toBe(false);
    const job = (target: string) => ({ target }) as Parameters<typeof room.restart>[0] & never;
    expect(await room.installUpdate!(job("host"), {} as never)).toBe("installed host");
    expect(() => room.installUpdate!(job("container-daemon"), {} as never)).toThrow(
      RoomMaintenanceRefusedError,
    );
    expect(runs).toEqual([]);
  });

  test("a room accepts only reviewed settings, so maintenance added later is refused by default", async () => {
    const base = config(launchd);
    const room = {
      ...base,
      host: { ...base.host, chats: "refused" },
      container: { ...base.container, runtime: "room" },
    };
    const deployment = { installRoot: "/srv/vorteo", sourceDirectory: "/srv/vorteo/source" };
    // The four settings the first refusal list missed, through the real loader.
    await expect(
      read({
        ...room,
        container: {
          ...room.container,
          supervisorMaintenance: {
            node: "/srv/vorteo/node",
            script: "/srv/vorteo/replace-supervisor.mjs",
            sha256: "c".repeat(64),
          },
        },
      }),
    ).rejects.toThrow(/plain-systemd room: container\.supervisorMaintenance/);
    await expect(
      read({ ...room, deployment: { ...deployment, containerHome: "/srv/vorteo/dev-home" } }),
    ).rejects.toThrow(/plain-systemd room: deployment\.containerHome/);

    // Every setting the schemas know, present and future, is refused unless it is on the
    // reviewed list. The lists are read from the schemas, so a new setting lands here unreviewed.
    const parsed = InstallationConfigSchema.parse(room);
    const shapes = {
      "": Object.keys(InstallationConfigSchema.shape),
      "container.": Object.keys(ContainerDaemonSchema.shape),
      "deployment.": Object.keys(InstallationDeploymentSchema.shape),
    };
    for (const [prefix, keys] of Object.entries(shapes))
      for (const key of keys) {
        const name = `${prefix}${key}`;
        const candidate: Record<string, unknown> = structuredClone(parsed);
        const section = prefix.slice(0, -1);
        if (prefix === "") candidate[key] ??= {};
        else candidate[section] = { ...(candidate[section] as object), [key]: {} };
        const refused = roomConfigurationProblems(
          candidate as unknown as InstallationConfig,
        ).includes(name);
        expect([name, refused]).toEqual([name, !ROOM_REVIEWED_SETTINGS.has(name)]);
      }
    for (const name of [
      "containerSourceUpdates",
      "container.supervisorMaintenance",
      "container.persistentRegistration",
      "container.factoryRuntimeAdoption",
      "container.engineRestart",
      "container.engineRecovery",
      "container.bootEntrySwitch",
      "container.factoryGate",
      "deployment.containerDirectory",
      "deployment.containerHome",
    ])
      expect(ROOM_REVIEWED_SETTINGS.has(name)).toBe(false);
    // A Docker Dev is untouched by the room rule.
    expect(roomConfigurationProblems(InstallationConfigSchema.parse(base))).toEqual([]);

    // Upgrades never count a room as a Dev they rebuild, with or without a deployment record.
    expect(managedDev(parsed)).toBe(false);
    expect(managedDev({ ...parsed, deployment })).toBe(false);
    expect(managedDev(InstallationConfigSchema.parse(base))).toBe(true);
  });

  test("a room reaches the coordinator on its own listener, never under an owner authority", async () => {
    const base = config(launchd);
    const room = {
      ...base,
      host: { ...base.host, chats: "refused" },
      container: { ...base.container, runtime: "room" },
    };
    const access = (gateRoute: Record<string, unknown>) => ({ remote: "tailscale", gateRoute });
    // The coordinator's own loopback authorities serve the owner interface.
    for (const authority of ["127.0.0.1:4000", "localhost:4000"])
      await expect(read({ ...base, access: access({ authority }) })).rejects.toThrow(
        "The gate route authority must not be an owner authority",
      );
    const route = { authority: "127.0.0.1:6790", roomListenPort: 4001 };
    expect((await read({ ...room, access: access(route) })).access?.gateRoute).toEqual(route);
    // A room without its own listener would share the owner's, so it is refused.
    await expect(
      read({ ...room, access: access({ authority: "127.0.0.1:6790" }) }),
    ).rejects.toThrow("A plain-systemd room's gate route requires access.gateRoute.roomListenPort");
    for (const roomListenPort of [4000, 1, 2])
      await expect(
        read({ ...room, access: access({ ...route, roomListenPort }) }),
      ).rejects.toThrow();
    await expect(
      read({ ...room, access: access({ ...route, listenAddress: "172.17.0.1" }) }),
    ).rejects.toThrow("A plain-systemd room's gate route listens on loopback only");
    // Docker Dev keeps the gate's shared listener.
    await expect(read({ ...base, access: access(route) })).rejects.toThrow(
      "access.gateRoute.roomListenPort is only for a plain-systemd room",
    );
  });

  test("an agent credential speaks for exactly one environment, named by the configuration", async () => {
    const hash = (token: string) => createHash("sha256").update(token).digest("hex");
    const base = {
      ...config(launchd),
      hostAgentTokenHash: hash("host-token"),
      containerAgentTokenHash: hash("room-token"),
    };
    const room = await read({
      ...base,
      host: { ...base.host, chats: "refused" },
      container: { ...base.container, runtime: "room" },
    });
    // A room's credential is the room and nothing else; no input but the token decides.
    expect(installationAgentPrincipal(room, "room-token")).toEqual({
      kind: "container",
      requester: "container-agent",
      serverId: "dev",
    });
    expect(installationAgentPrincipal(room, "host-token")).toEqual({
      kind: "host",
      requester: "host-agent",
      serverId: "host",
    });
    for (const token of [null, "", "room-token ", hash("room-token")])
      expect(installationAgentPrincipal(room, token)).toBeNull();
    // Without the environment the credential is nobody, even though its hash is still configured.
    const { container: _container, ...alone } = base;
    const hostOnlyConfig = await read({
      ...alone,
      public: { ...alone.public, environments: [alone.public.environments[0]] },
    });
    expect(installationAgentPrincipal(hostOnlyConfig, "room-token")).toBeNull();
    expect(
      installationAgentPrincipal({ ...room, public: hostOnlyConfig.public }, "room-token"),
    ).toBeNull();
  });
});

describe("Host-owned Codex sign-in", () => {
  test("is off by default and turns on only with an explicit true", () => {
    const base = InstallationConfigSchema.parse(
      config({ launchdService: "gui/501/local.vorteo.fixture" }),
    );
    expect(codexHostRefreshEnabled(base)).toBe(false);
    expect(
      codexHostRefreshEnabled(InstallationConfigSchema.parse({ ...base, codexHostRefresh: true })),
    ).toBe(true);
    expect(codexHostRefreshEnabled({ ...base, codexHostRefresh: false })).toBe(false);
  });
});
