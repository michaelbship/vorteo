import { helperReviewFixture } from "./helper-review.fixture";
import type {
  InstallationEnrollmentStatus,
  InstallationRecoveryAccessStatus,
} from "@getpaseo/protocol/installation-enrollment";
import {
  InstallationRequestFailed,
  InstallationRequestTimedOut,
  InstallationRouteUnavailable,
  OWNER_BOOT_READ_TIMEOUT_MS,
  OwnerAccessExpired,
  requestInstallationOwner,
} from "./client";
import { expect, test, vi } from "vitest";
import {
  HOLD_STOPS_AT,
  InstallationClient,
  OPERATION_PROGRESS,
  hasInstallationConnections,
} from "./client";

// The progress and hold-stop flags are requested only once the protocol defines their fields, so
// these expectations hold whichever of the interface and coordinator changes merges first.
const PROGRESS_SUFFIX = OPERATION_PROGRESS ? "&operationProgress=1" : "";
const HOLD_STOPS_AT_SUFFIX = HOLD_STOPS_AT ? "&holdStopsAt=1" : "";
import type { HostProfile } from "@/types/host-connection";
import {
  validateExecutionInstallation,
  type InstallationUnlock,
} from "@getpaseo/protocol/execution-installation";
import type { InstallationSnapshot } from "@getpaseo/protocol/installation-upgrades";
import {
  maintenanceTaskTarget,
  installationMaintenancePrompt,
  resolveMaintenanceTaskTarget,
} from "./maintenance-task";

const installation = validateExecutionInstallation({
  version: 1,
  installationId: "3386c661-7e90-4e01-abf7-e7ca3b9fca00",
  origin: "https://owner.example.test",
  environments: [
    { kind: "container", serverId: "guest-id", endpoint: "guest.example.test", useTls: true },
    { kind: "host", serverId: "host-id", endpoint: "host.example.test", useTls: true },
  ],
});

test("reload recognizes both saved installation connections and rejects partial or changed targets", () => {
  const profiles: Pick<HostProfile, "serverId" | "connections" | "password">[] =
    installation.environments.map((environment) => ({
      serverId: environment.serverId,
      password: "saved-connection-password",
      connections: [
        {
          id: environment.kind,
          type: "directTcp",
          endpoint: `${environment.endpoint}:443`,
          useTls: true,
        },
      ],
    }));
  expect(hasInstallationConnections(installation, profiles)).toBe(true);
  expect(hasInstallationConnections(installation, profiles.slice(0, 1))).toBe(false);
  profiles[1].connections = [
    {
      id: "host",
      type: "directTcp",
      endpoint: "other.example.test:443",
      useTls: true,
    },
  ];
  expect(hasInstallationConnections(installation, profiles)).toBe(false);
  profiles[1].password = undefined;
  profiles[1].connections = [
    { id: "host", type: "directTcp", endpoint: "host.example.test:443", useTls: true },
  ];
  expect(hasInstallationConnections(installation, profiles)).toBe(false);
});

test("unlock registers only the reviewed Host even when a legacy credential is returned", async () => {
  const registrations: InstallationUnlock["connections"][] = [];
  const client = new InstallationClient(installation, {
    request: async () => ({
      installationId: installation.installationId,
      connections: installation.environments.map((environment) => ({
        ...environment,
        password: `${environment.kind}-password`,
      })),
    }),
    register: {
      installExecutionEnvironments: async (connections) => {
        registrations.push(connections);
      },
    },
  });
  await client.unlock("owner-password");
  expect(registrations).toHaveLength(1);
  expect(registrations[0]?.map((environment) => environment.kind)).toEqual(["host"]);
});

test("an endpoint or identity change rejects the entire unlock before any credentials are registered", async () => {
  let registered = false;
  const client = new InstallationClient(installation, {
    request: async () => ({
      installationId: installation.installationId,
      connections: installation.environments.map((environment) => ({
        ...environment,
        endpoint: "attacker.example.test",
        password: "secret",
      })),
    }),
    register: {
      installExecutionEnvironments: async () => {
        registered = true;
      },
    },
  });
  await expect(client.unlock("owner-password")).rejects.toThrow("reviewed environment");
  expect(registered).toBe(false);
  await expect(client.listRestarts()).rejects.toThrow("Unlock");
});

test("maintenance drafts target the host even if only the container is online and never silently substitute it", () => {
  expect(maintenanceTaskTarget(installation, ["guest-id", "host-id"])).toBe("host-id");
  expect(() => maintenanceTaskTarget(installation, ["guest-id"])).toThrow("host environment");
  expect(() => maintenanceTaskTarget(null, ["guest-id"])).toThrow("host environment");
  expect(installationMaintenancePrompt("Review upstream")).toContain("wait for owner approval");
});

test("a served page without an installation descriptor is a container-only installation", () => {
  // The coordinator serves every current installation's page with a descriptor.
  expect(resolveMaintenanceTaskTarget(null, ["guest-id"], true)).toEqual({ status: "no-host" });
  expect(() => maintenanceTaskTarget(null, ["guest-id"], true)).toThrow("no Host environment");
  // Native apps, Electron and demos never receive a descriptor, so absence proves nothing.
  expect(resolveMaintenanceTaskTarget(null, ["guest-id"], false)).toEqual({
    status: "host-offline",
  });
  // A Host that exists but is offline keeps the reconnect message, never the installer card.
  expect(resolveMaintenanceTaskTarget(installation, ["guest-id"], true)).toEqual({
    status: "host-offline",
  });
});

test("session-capable clients discard the password and restore verified connections", async () => {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(
        JSON.stringify({ sessions: true, passwordFile: "/installation/owner-password" }),
      ),
  );
  try {
    const calls: Array<[string, string]> = [];
    const connections = {
      installationId: installation.installationId,
      connections: installation.environments.map((environment) => ({
        ...environment,
        password: `${environment.kind}-password`,
      })),
    };
    let authenticated = false;
    const client = new InstallationClient(installation, {
      request: async (route, password) => {
        calls.push([route, password]);
        if (route === "bootstrap") throw new InstallationRouteUnavailable("unavailable");
        if (route === "session") return { authenticated, expiresAt: null };
        if (route === "unlock") {
          authenticated = true;
          return connections;
        }
        if (route === "connections") return connections;
        if (route === "lock") return { locked: true };
        return [];
      },
      register: { installExecutionEnvironments: async () => {} },
    });
    expect(await client.restoreSession()).toBe(false);
    await client.unlock("recovery-password");
    await client.listRestarts();
    expect(calls.at(-1)).toEqual([
      "restarts/query?sourceUpdates=1&sourceBatches=1&containerSourceUpdates=1&supervisorMaintenance=1&hostAutomaticRestarts=1&factoryRuntimeAdoption=1&engineRestart=1&engineRecovery=1&hostLauncherUpdate=1&bootEntrySwitch=1&delegatedRequests=1&restartHoldDeadline=1" +
        PROGRESS_SUFFIX +
        HOLD_STOPS_AT_SUFFIX,
      "",
    ]);
    expect(await client.restoreSession()).toBe(true);
    expect(calls.at(-1)).toEqual(["connections", ""]);
    await client.lock();
    await expect(client.listRestarts()).rejects.toThrow("Unlock");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("capable installation clients request extended restart details without changing legacy requests", async () => {
  const calls: string[] = [];
  const client = new InstallationClient(
    { ...installation, idleRestarts: true },
    {
      request: async (route) => {
        calls.push(route);
        if (route === "unlock")
          return {
            installationId: installation.installationId,
            connections: installation.environments.map((environment) =>
              Object.assign({}, environment, { password: "test-password" }),
            ),
          };
        return [];
      },
      register: { installExecutionEnvironments: async () => {} },
    },
  );
  await client.unlock("test-owner");
  await client.listRestarts();
  expect(calls).toEqual([
    "unlock",
    "restarts/query?idleRestarts=1&sourceUpdates=1&sourceBatches=1&containerSourceUpdates=1&supervisorMaintenance=1&hostAutomaticRestarts=1&factoryRuntimeAdoption=1&engineRestart=1&engineRecovery=1&hostLauncherUpdate=1&bootEntrySwitch=1&delegatedRequests=1&restartHoldDeadline=1" +
      PROGRESS_SUFFIX +
      HOLD_STOPS_AT_SUFFIX,
  ]);
});

test("helper client preserves exact approval binding and reads old coordinators without requests", async () => {
  const calls: Array<{ path: string; body: unknown }> = [];
  let available = false;
  let now = 1_000;
  const client = new InstallationClient(installation, {
    now: () => now,
    request: async (path, _password, body) => {
      calls.push({ path, body });
      if (path === "unlock")
        return {
          installationId: installation.installationId,
          connections: installation.environments.map((environment) =>
            Object.assign({}, environment, { password: "fixture" }),
          ),
        };
      if (path === "helpers/query") {
        if (!available) throw new InstallationRouteUnavailable();
        return { jobs: [helperReviewFixture] };
      }
      return helperReviewFixture;
    },
    register: { installExecutionEnvironments: async () => {} },
  });
  await expect(client.listHelpers()).rejects.toThrow("Unlock");
  await client.unlock("fixture-owner");
  expect(await client.listHelpers()).toEqual([]);
  const callsAfterUnavailable = calls.length;
  now += 5_000;
  expect(await client.listHelpers()).toEqual([]);
  expect(calls).toHaveLength(callsAfterUnavailable);
  await client.lock();
  await expect(client.listHelpers()).rejects.toThrow("Unlock");
  await client.unlock("fixture-owner");
  available = true;
  now += 55_000;
  expect(await client.listHelpers()).toEqual([helperReviewFixture]);
  expect(await client.listHelpers()).toEqual([helperReviewFixture]);
  await client.decideHelper(helperReviewFixture, "approve");
  expect(calls.at(-1)).toEqual({
    path: "helpers/decision",
    body: {
      id: helperReviewFixture.id,
      revision: helperReviewFixture.revision,
      planSha256: helperReviewFixture.planSha256,
      operation: "native-helper-install",
      decision: "approve",
    },
  });
  await client.decideHelper(helperReviewFixture, "verify-installed");
  expect(calls.at(-1)).toEqual({
    path: "helpers/verify-installed",
    body: {
      id: helperReviewFixture.id,
      revision: helperReviewFixture.revision,
      planSha256: helperReviewFixture.planSha256,
      operation: "native-helper-verify-installed",
    },
  });
});

test("monitor client fails closed with legacy coordinator, rediscovers and binds exact approval", async () => {
  const { monitorReviewFixture: job } = await import("./preview-monitor-review.fixture");
  let now = 0;
  let available = false;
  let tamper = false;
  const calls: Array<{ path: string; body: unknown }> = [];
  const client = new InstallationClient(installation, {
    now: () => now,
    request: async (path, _password, body) => {
      calls.push({ path, body });
      if (path === "unlock")
        return {
          installationId: installation.installationId,
          connections: installation.environments.map((e) =>
            Object.assign({}, e, { password: "fixture" }),
          ),
        };
      if (path === "monitors/query") {
        if (!available) throw new InstallationRouteUnavailable();
        return { jobs: [job] };
      }
      return tamper ? { ...job, revision: "00000000-0000-4000-8000-000000000005" } : job;
    },
    register: { installExecutionEnvironments: async () => {} },
  });
  await expect(client.listMonitors()).rejects.toThrow("Unlock");
  await client.unlock("owner");
  expect(await client.listMonitors()).toEqual([]);
  const n = calls.length;
  now = 5000;
  expect(await client.listMonitors()).toEqual([]);
  expect(calls).toHaveLength(n);
  available = true;
  now = 60000;
  expect(await client.listMonitors()).toEqual([job]);
  await client.decideMonitor(job, "approve");
  expect(calls.at(-1)).toEqual({
    path: "monitors/decision",
    body: {
      id: job.id,
      revision: job.revision,
      planSha256: job.planSha256,
      operation: job.operation,
      decision: "approve",
    },
  });
  tamper = true;
  await expect(client.decideMonitor(job, "cancel")).rejects.toThrow("changed");
  await client.lock();
  await expect(client.listMonitors()).rejects.toThrow("Unlock");
});

test("daemon automation requires unlocked access and refuses writes without supported query", async () => {
  const calls: string[] = [];
  let supported = false;
  const preference = { revision: null, enabled: false, enabledAfter: null, legacyHostOnly: false };
  const client = new InstallationClient(installation, {
    request: async (resource) => {
      calls.push(resource);
      if (resource === "unlock")
        return {
          installationId: installation.installationId,
          connections: installation.environments.map((environment) => ({
            kind: environment.kind,
            serverId: environment.serverId,
            endpoint: environment.endpoint,
            useTls: environment.useTls,
            password: "fixture-password",
          })),
        };
      if (!supported) throw new InstallationRouteUnavailable("Unavailable");
      return preference;
    },
    register: { installExecutionEnvironments: async () => {} },
  });
  await expect(client.daemonAutomation()).rejects.toThrow("Unlock installation controls first");
  expect(calls).toEqual([]);
  await client.unlock("owner-password");
  expect(await client.daemonAutomation()).toBeNull();
  await expect(client.changeDaemonAutomation(preference, true)).rejects.toThrow("unavailable");
  expect(calls).toEqual(["unlock", "maintenance-permissions/query", "daemon-automation/query"]);
  supported = true;
  expect(await client.daemonAutomation()).toEqual(preference);
  supported = false;
  await expect(client.daemonAutomation()).rejects.toThrow("Unavailable");
});

test("Dev repair capability loss fails closed and preparation sends only the exact request identity", async () => {
  let available = true;
  const sent: Array<{ path: string; body: unknown }> = [];
  const id = "c429363b-8277-4d56-8f46-029b0c05668c";
  const revision = "b752672e-bd0e-4464-8367-41fb0a695eb2";
  const client = new InstallationClient(installation, {
    request: async (path, _password, body) => {
      if (path === "unlock")
        return {
          installationId: installation.installationId,
          connections: installation.environments.map((item) =>
            Object.assign({}, item, { password: "fixture" }),
          ),
        };
      if (!available) throw new InstallationRouteUnavailable("Unavailable");
      sent.push({ path, body });
      return path === "dev-repair/query" ? { available: true, preparingIds: [] } : { id, revision };
    },
    register: { installExecutionEnvironments: async () => {} },
  });
  await client.unlock("fixture");
  await client.devRepairStatus();
  await client.prepareDevRepair({ id, revision } as Parameters<typeof client.prepareDevRepair>[0]);
  expect(sent.at(-1)).toEqual({
    path: "dev-repair/prepare",
    body: { id, revision },
  });
  available = false;
  await expect(client.devRepairStatus()).rejects.toThrow("Unavailable");
  const before = sent.length;
  await expect(
    client.prepareDevRepair({ id, revision } as Parameters<typeof client.prepareDevRepair>[0]),
  ).rejects.toThrow("Update the coordinator");
  expect(sent).toHaveLength(before);
});

test("maintenance status distinguishes an older coordinator from a failed observation", async () => {
  let outcome: "old" | "ready" | "failed" = "old";
  const status = {
    version: 1,
    checkedAt: new Date().toISOString(),
    paths: [],
    preference: { revision: null, enabled: false, enabledAfter: null, legacyHostOnly: true },
  };
  const client = new InstallationClient(installation, {
    request: async (resource) => {
      if (resource === "unlock")
        return {
          installationId: installation.installationId,
          connections: installation.environments.map((environment) => ({
            kind: environment.kind,
            serverId: environment.serverId,
            endpoint: environment.endpoint,
            useTls: environment.useTls,
            password: "fixture",
          })),
        };
      if (outcome === "old") throw new InstallationRouteUnavailable("Update coordinator");
      if (outcome === "failed") throw new Error("Observation failed");
      return status;
    },
    register: { installExecutionEnvironments: async () => {} },
  });
  await expect(client.maintenanceStatus()).rejects.toThrow("Unlock");
  await client.unlock("owner-password");
  expect(await client.maintenanceStatus()).toBeNull();
  outcome = "ready";
  expect(await client.maintenanceStatus()).toEqual(status);
  outcome = "old";
  await expect(client.maintenanceStatus()).rejects.toThrow("Update coordinator");
  outcome = "failed";
  await expect(client.maintenanceStatus()).rejects.toThrow("Observation failed");
});

test("enrollment status binds the installation and distinguishes missing routes from later failures", async () => {
  let outcome: "old" | "ready" | "wrong-installation" = "old";
  const status: InstallationEnrollmentStatus = {
    version: 1,
    installationId: installation.installationId,
    checkedAt: new Date().toISOString(),
    authority: "not-enrolled",
    grantRevision: null,
    activation: "not-enrolled",
    completedSteps: 0,
    totalSteps: 0,
    services: [],
    steps: [],
  };
  const resources: string[] = [];
  const client = new InstallationClient(installation, {
    request: async (resource) => {
      resources.push(resource);
      if (resource === "unlock")
        return {
          installationId: installation.installationId,
          connections: installation.environments.map((environment) => ({
            kind: environment.kind,
            serverId: environment.serverId,
            endpoint: environment.endpoint,
            useTls: environment.useTls,
            password: "fixture",
          })),
        };
      if (outcome === "old") throw new InstallationRouteUnavailable("Route unavailable");
      if (outcome === "wrong-installation")
        return { ...status, installationId: "00000000-0000-4000-8000-000000000099" };
      return status;
    },
    register: { installExecutionEnvironments: async () => {} },
  });
  await expect(client.enrollmentStatus()).rejects.toThrow("Unlock");
  await client.unlock("owner-password");
  expect(await client.enrollmentStatus()).toBeNull();
  outcome = "ready";
  expect(await client.enrollmentStatus()).toEqual(status);
  outcome = "old";
  await expect(client.enrollmentStatus()).rejects.toThrow("Route unavailable");
  outcome = "wrong-installation";
  await expect(client.enrollmentStatus()).rejects.toThrow("another installation");
  expect(
    resources
      .filter((resource) => resource !== "unlock")
      .every((resource) => resource === "enrollment/query"),
  ).toBe(true);
});

test("maintenance queue binds installation identity and cancellation uses the reviewed revision", async () => {
  const job = {
    id: "00000000-0000-4000-8000-000000000001",
    revision: "00000000-0000-4000-8000-000000000002",
    target: "maintenance-controller",
    operation: "replacement",
    reason: "Install reviewed controller",
    createdAt: "2026-10-15T20:00:00.000Z",
    status: "approved",
    detail: "Waiting for cancellation interval",
    cancelable: true,
    dispatchAfter: "2026-10-15T20:00:30.000Z",
    generation: null,
    outcome: null,
    observedAt: null,
  } as const;
  const resolved = {
    ...job,
    status: "failed" as const,
    cancelable: false,
    resolvedBy: { requestId: "00000000-0000-4000-8000-000000000003" },
  };
  let understandsRecoveryLink = false;
  let wrongInstallation = false;
  let failCancellation = false;
  const calls: { path: string; body: unknown }[] = [];
  const client = new InstallationClient(installation, {
    request: async (path, _password, body) => {
      calls.push({ path, body });
      if (path === "unlock")
        return {
          installationId: installation.installationId,
          connections: installation.environments.map((environment) => ({
            kind: environment.kind,
            serverId: environment.serverId,
            endpoint: environment.endpoint,
            useTls: environment.useTls,
            password: "fixture",
          })),
        };
      if (
        path ===
        `maintenance-services/query${OPERATION_PROGRESS ? "?operationProgress=1&" : "?"}recoveryLink=1`
      )
        return {
          installationId: wrongInstallation
            ? "00000000-0000-4000-8000-000000000099"
            : installation.installationId,
          available: true,
          jobs: [understandsRecoveryLink ? resolved : job],
        };
      if (failCancellation) throw new Error("Maintenance changed before cancellation");
      return { ...job, status: "rejected", cancelable: false };
    },
    register: { installExecutionEnvironments: async () => {} },
  });
  await expect(client.maintenanceServices()).rejects.toThrow("Unlock");
  await client.unlock("owner-password");
  expect((await client.maintenanceServices()).jobs).toEqual([job]);
  understandsRecoveryLink = true;
  expect((await client.maintenanceServices()).jobs).toEqual([resolved]);
  wrongInstallation = true;
  await expect(client.maintenanceServices()).rejects.toThrow("another installation");
  expect((await client.cancelMaintenanceService(job)).status).toBe("rejected");
  expect(calls.at(-1)).toEqual({
    path: "maintenance-services/cancel",
    body: { id: job.id, revision: job.revision },
  });
  failCancellation = true;
  await expect(client.cancelMaintenanceService(job)).rejects.toThrow("changed before cancellation");
  await expect(
    client.cancelMaintenanceService({ ...job, status: "running", cancelable: false }),
  ).rejects.toThrow("already dispatched");
});

test("recovery bookmark binds the installation and distinguishes missing routes from later failures", async () => {
  let outcome: "old" | "ready" | "wrong-installation" = "old";
  const status: InstallationRecoveryAccessStatus = {
    version: 1,
    installationId: installation.installationId,
    checkedAt: new Date().toISOString(),
    status: "verified",
    url: "https://machine.tail123.ts.net:8443",
    validUntil: new Date(Date.now() + 30_000).toISOString(),
  };
  const resources: string[] = [];
  const client = new InstallationClient(installation, {
    request: async (resource) => {
      resources.push(resource);
      if (resource === "unlock")
        return {
          installationId: installation.installationId,
          connections: installation.environments.map((environment) => ({
            kind: environment.kind,
            serverId: environment.serverId,
            endpoint: environment.endpoint,
            useTls: environment.useTls,
            password: "fixture",
          })),
        };
      if (outcome === "old") throw new InstallationRouteUnavailable("Route unavailable");
      if (outcome === "wrong-installation")
        return { ...status, installationId: "00000000-0000-4000-8000-000000000099" };
      return status;
    },
    register: { installExecutionEnvironments: async () => {} },
  });
  await expect(client.recoveryAccess()).rejects.toThrow("Unlock");
  await client.unlock("owner-password");
  expect(await client.recoveryAccess()).toBeNull();
  outcome = "ready";
  expect(await client.recoveryAccess()).toEqual(status);
  outcome = "old";
  await expect(client.recoveryAccess()).rejects.toThrow("Route unavailable");
  outcome = "wrong-installation";
  await expect(client.recoveryAccess()).rejects.toThrow("another installation");
  expect(
    resources
      .filter((resource) => resource !== "unlock")
      .every((resource) => resource === "recovery-access/query"),
  ).toBe(true);
});

test("session host client hides on old coordinators and binds requests and decisions exactly", async () => {
  const { sessionHostJobFixture: job, sessionHostStatusFixture: status } =
    await import("./session-host-review.fixture");
  const calls: { path: string; body: unknown }[] = [];
  let available = false;
  let later = false;
  let now = 1_000;
  const client = new InstallationClient(installation, {
    now: () => now,
    request: async (path, _password, body) => {
      calls.push({ path, body });
      if (path === "unlock")
        return {
          installationId: installation.installationId,
          connections: installation.environments.map((environment) =>
            Object.assign({}, environment, { password: "fixture" }),
          ),
        };
      if (!available) throw new InstallationRouteUnavailable();
      if (path === "session-host/query") {
        if (!later) return { jobs: [job], status };
        return {
          jobs: [{ ...job, later: 1, plan: { ...job.plan, later: 1 }, host: { pid: 1, later: 1 } }],
          status: { ...status, later: 1, detail: { ...status.detail, later: 1 } },
          restartSupported: true,
          later: 1,
        };
      }
      if (path === "session-host/request") {
        const request = body as { id: string };
        return { ...job, id: request.id };
      }
      return job;
    },
    register: { installExecutionEnvironments: async () => {} },
  });
  await expect(client.sessionHost()).rejects.toThrow("Unlock");
  await client.unlock("fixture-owner");
  // An older coordinator: the card hides, and the route is not probed again for a minute.
  expect(await client.sessionHost()).toBeNull();
  const afterUnavailable = calls.length;
  now += 5_000;
  expect(await client.sessionHost()).toBeNull();
  expect(calls).toHaveLength(afterUnavailable);
  await expect(client.requestSessionHost("session-host-install", "reason")).rejects.toThrow(
    "Update the coordinator",
  );
  expect(calls).toHaveLength(afterUnavailable);

  available = true;
  now += 60_000;
  expect(await client.sessionHost()).toEqual({ jobs: [job], status });
  // The query declares every addition this interface parses, for coordinators that gate them.
  expect(calls.at(-1)).toEqual({
    path: "session-host/query",
    body: { restart: true, indicator: true, upgrade: true },
  });
  // A coordinator that adds fields anywhere in the reply never breaks this interface again.
  later = true;
  const tolerated = await client.sessionHost();
  expect(tolerated?.jobs[0]?.id).toBe(job.id);
  expect(tolerated?.status?.detail?.label).toBe(status.detail?.label);
  later = false;
  const requested = await client.requestSessionHost("session-host-install", "Owner request");
  const sent = calls.at(-1)!;
  expect(sent.path).toBe("session-host/request");
  expect(sent.body).toEqual({
    id: requested.id,
    operation: "session-host-install",
    reason: "Owner request",
  });
  expect(requested.id).toMatch(/^[0-9a-f-]{36}$/);

  await client.decideSessionHost(job, "approve");
  expect(calls.at(-1)).toEqual({
    path: "session-host/decision",
    body: {
      operation: job.operation,
      id: job.id,
      revision: job.revision,
      planSha256: job.planSha256,
      decision: "approve",
    },
  });

  // Once supported, losing the route is a failure rather than a silently hidden card.
  available = false;
  await expect(client.sessionHost()).rejects.toBeInstanceOf(InstallationRouteUnavailable);
});

test("session host decisions refuse a receipt for a different plan", async () => {
  const { sessionHostJobFixture: job } = await import("./session-host-review.fixture");
  const client = new InstallationClient(installation, {
    request: async (path) =>
      path === "unlock"
        ? {
            installationId: installation.installationId,
            connections: installation.environments.map((environment) =>
              Object.assign({}, environment, { password: "fixture" }),
            ),
          }
        : { ...job, planSha256: "c".repeat(64) },
    register: { installExecutionEnvironments: async () => {} },
  });
  await client.unlock("fixture-owner");
  await expect(client.decideSessionHost(job, "approve")).rejects.toThrow("receipt changed");
});

test("session host query keeps jobs when the coordinator could not inspect the job", async () => {
  const { sessionHostJobFixture: job } = await import("./session-host-review.fixture");
  const client = new InstallationClient(installation, {
    request: async (path) =>
      path === "unlock"
        ? {
            installationId: installation.installationId,
            connections: installation.environments.map((environment) =>
              Object.assign({}, environment, { password: "fixture" }),
            ),
          }
        : { jobs: [job], status: null },
    register: { installExecutionEnvironments: async () => {} },
  });
  await client.unlock("fixture-owner");
  expect(await client.sessionHost()).toEqual({ jobs: [job], status: null });
});

test("full maintenance delegation requires unlocked access and a supported query", async () => {
  const calls: string[] = [];
  const bodies: unknown[] = [];
  let supported = false;
  const preference = { available: true, revision: null, enabled: false, activatedAt: null };
  const client = new InstallationClient(installation, {
    request: async (resource, _password, body) => {
      calls.push(resource);
      bodies.push(body);
      if (resource === "unlock")
        return {
          installationId: installation.installationId,
          connections: installation.environments.map((environment) => ({
            kind: environment.kind,
            serverId: environment.serverId,
            endpoint: environment.endpoint,
            useTls: environment.useTls,
            password: "fixture-password",
          })),
        };
      if (!supported) throw new InstallationRouteUnavailable("Unavailable");
      return preference;
    },
    register: { installExecutionEnvironments: async () => {} },
  });
  await expect(client.maintenanceDelegation()).rejects.toThrow(
    "Unlock installation controls first",
  );
  expect(calls).toEqual([]);
  await client.unlock("owner-password");
  expect(await client.maintenanceDelegation()).toBeNull();
  await expect(client.changeMaintenanceDelegation(preference, true)).rejects.toThrow("unavailable");
  expect(calls).toEqual(["unlock", "maintenance-delegation/query?management=1"]);
  supported = true;
  expect(await client.maintenanceDelegation()).toEqual(preference);
  await client.changeMaintenanceDelegation(preference, true);
  // Management follows the full grant, so no separate switch is sent.
  expect(bodies.at(-1)).toEqual({ expectedRevision: null, enabled: true });
  supported = false;
  await expect(client.maintenanceDelegation()).rejects.toThrow("Unavailable");
});

const hostOnly = validateExecutionInstallation({
  version: 1,
  installationId: "3386c661-7e90-4e01-abf7-e7ca3b9fca01",
  origin: "http://localhost:6767",
  environments: [{ kind: "host", serverId: "host-id", endpoint: "127.0.0.1:6768", useTls: false }],
});

test("a Host-only installation unlocks and restores its single connection", async () => {
  const registrations: InstallationUnlock["connections"][] = [];
  const client = new InstallationClient(hostOnly, {
    request: async () => ({
      installationId: hostOnly.installationId,
      connections: [{ ...hostOnly.environments[0]!, password: "host-password" }],
    }),
    register: {
      installExecutionEnvironments: async (connections) => {
        registrations.push(connections);
      },
    },
  });
  await client.unlock("owner-password");
  expect(registrations[0]?.map((environment) => environment.kind)).toEqual(["host"]);
});

test("snapshot and upgrade queries hide on older coordinators and bind restore parts", async () => {
  const requests: [string, unknown][] = [];
  let supported = false;
  const snapshot: InstallationSnapshot = {
    version: 1,
    id: "20261030T120000Z",
    createdAt: "2026-10-30T12:00:00.000Z",
    reason: "owner",
    parts: [{ kind: "host-home", source: "/Users/owner/.vorteo", files: 3, bytes: 10 }],
  };
  const client = new InstallationClient(installation, {
    request: async (path, _password, body) => {
      requests.push([path, body]);
      if (!supported) throw new InstallationRouteUnavailable("Route unavailable");
      if (path === "snapshots/restore")
        return {
          id: "6f1d7c2e-3c1b-4b8f-9d0a-1e2f3a4b5c6d",
          snapshotId: snapshot.id,
          status: "running",
          step: "stop",
          detail: "",
          startedAt: snapshot.createdAt,
          updatedAt: snapshot.createdAt,
        };
      return {
        installationId: installation.installationId,
        connections: installation.environments.map((environment) =>
          Object.assign({ password: "password" }, environment),
        ),
      };
    },
    register: { installExecutionEnvironments: async () => {} },
  });
  await expect(client.snapshots()).rejects.toThrow("Unlock installation controls first");
  supported = true;
  await client.unlock("owner-password");
  supported = false;
  expect(await client.snapshots()).toBeNull();
  expect(await client.upgradeStatus()).toBeNull();
  supported = true;
  const status = await client.restoreSnapshot(snapshot, ["host-home"]);
  expect(status.snapshotId).toBe(snapshot.id);
  expect(requests.at(-1)).toEqual(["snapshots/restore", { id: snapshot.id, parts: ["host-home"] }]);
});

test("a source upgrade cancel names the exact revision shown, and older coordinators hide the card", async () => {
  let available = true;
  const sent: Array<{ path: string; body: unknown }> = [];
  const upgrade = {
    kind: "source-upgrade",
    id: "6c0f2a1e-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
    revision: "7d1e3b2f-4c5e-4f60-9b1a-2d3e4f5a6b7c",
    sourceCommit: "a".repeat(40),
    previousCommit: "b".repeat(40),
    createdAt: "2026-11-08T12:00:00.000Z",
    status: "pending",
    detail:
      "Approved under owner maintenance delegation. Starts after 2026-11-08T12:00:30.000Z unless cancelled.",
    steps: [],
    reason: "Hotfix",
    requestedBy: "Host agent Builds",
    lastRelease: null,
  };
  const client = new InstallationClient(installation, {
    request: async (path, _password, body) => {
      if (path === "unlock")
        return {
          installationId: installation.installationId,
          connections: installation.environments.map((item) =>
            Object.assign({}, item, { password: "fixture" }),
          ),
        };
      if (!available) throw new InstallationRouteUnavailable("Unavailable");
      sent.push({ path, body });
      return { ...upgrade, status: "cancelled" };
    },
    register: { installExecutionEnvironments: async () => {} },
  });
  await client.unlock("fixture");
  await client.decideSourceUpgrade(upgrade as never, "cancel");
  expect(sent.at(-1)).toEqual({
    path: `source-upgrades/${upgrade.id}/decision`,
    body: { revision: upgrade.revision, decision: "cancel" },
  });
  available = false;
  await expect(client.sourceUpgradeStatus()).resolves.toBeNull();
});

test("an old lock's cookie deletion settles before a newer unlock, so the new session survives", async () => {
  // A cookie-aware stand-in for the coordinator: a response's Set-Cookie applies when it settles.
  const jar = { session: null as number | null, issued: 0 };
  const sent: string[] = [];
  let releaseLock: () => void = () => {};
  const unlockReply = () => ({
    installationId: installation.installationId,
    connections: installation.environments.map((environment) => ({
      ...environment,
      password: `${environment.kind}-password`,
    })),
  });
  const client = new InstallationClient(installation, {
    request: async (path) => {
      sent.push(path.split("?")[0]!);
      if (path === "unlock") {
        jar.session = ++jar.issued;
        return unlockReply();
      }
      if (path === "lock") {
        await new Promise<void>((resolve) => {
          releaseLock = resolve;
        });
        jar.session = null;
        return {};
      }
      if (path.startsWith("restarts/query")) {
        if (jar.session === null) throw new OwnerAccessExpired("No owner session");
        return [];
      }
      throw new Error(`Unexpected request ${path}`);
    },
    register: { installExecutionEnvironments: async () => {} },
  });
  client.sessionsSupported = true;
  await client.unlock("owner-password");
  const oldLock = client.lock();
  const newUnlock = client.unlock("owner-password");
  await Promise.resolve();
  // The new unlock waits for the outstanding lock instead of racing its cookie deletion.
  expect(sent).toEqual(["unlock", "lock"]);
  releaseLock();
  await oldLock;
  await newUnlock;
  expect(sent).toEqual(["unlock", "lock", "unlock"]);
  expect(jar.session).toBe(2);
  await expect(client.listRestarts()).resolves.toEqual([]);
});

test.each(["migrate-data", "retry"] as const)(
  "a long Dev %s polls its receipt without repeating the operation",
  async (action) => {
    const status = {
      revision: "before",
      state: "active",
      capabilities: { migrationPolling: true },
    };
    const onProgress = vi.fn();
    const progress =
      action === "retry"
        ? { phase: "finish", group: "receipt", processed: 0, total: 0, removalStep: "image" }
        : { phase: "copy", group: "agents", processed: 7, total: 40 };
    let submitted = 0;
    let job: string | undefined;
    const client = new InstallationClient(installation, {
      request: async (route, _password, body) => {
        if (route === "unlock")
          return {
            installationId: installation.installationId,
            connections: installation.environments.map((environment) =>
              Object.assign({}, environment, { password: environment.kind }),
            ),
          };
        if (route === "dev-environment/change") {
          submitted++;
          job = (body as { migrationJobId: string }).migrationJobId;
          return { migrationJobId: job };
        }
        if (!job) return status;
        expect(body).toEqual({ migrationJobId: job });
        if (!onProgress.mock.calls.length) return { migrationJobId: job, progress };
        return { ...status, revision: "after" };
      },
      register: { installExecutionEnvironments: async () => {} },
    });
    await client.unlock("owner-password");
    await client.devEnvironment();
    expect(
      (await client.changeDevEnvironment({ action, revision: "before" }, onProgress)).revision,
    ).toBe("after");
    expect(submitted).toBe(1);
    expect(onProgress.mock.calls).toEqual([[progress], [null]]);
  },
);

test("restoreSession collapses owner-access, session, and connections into one bootstrap POST when supported", async () => {
  const fetchSpy = vi.fn(async () => new Response(null, { status: 500 }));
  vi.stubGlobal("fetch", fetchSpy);
  try {
    const routes: string[] = [];
    const registered: InstallationUnlock["connections"][] = [];
    const client = new InstallationClient(installation, {
      request: async (route) => {
        routes.push(route);
        if (route === "bootstrap") {
          return {
            sessions: true,
            passwordFile: "/installation/owner-password",
            authenticated: true,
            expiresAt: "2027-01-01T00:00:00.000Z",
            installationId: installation.installationId,
            connections: installation.environments.map((environment) => ({
              ...environment,
              password: `${environment.kind}-password`,
            })),
          };
        }
        throw new Error(`Unexpected route: ${route}`);
      },
      register: {
        installExecutionEnvironments: async (connections) => {
          registered.push(connections);
        },
      },
    });
    expect(await client.restoreSession()).toBe(true);
    expect(routes).toEqual(["bootstrap"]);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(client.sessionsSupported).toBe(true);
    expect(client.passwordFile).toBe("/installation/owner-password");
    expect(registered).toHaveLength(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("restoreSession handles unauthenticated bootstrap 401 cleanly and reads owner-access metadata", async () => {
  const fetchSpy = vi.fn(
    async (_input: RequestInfo | URL) =>
      new Response(
        JSON.stringify({
          sessions: true,
          passwordFile: "/installation/owner-password",
          liveDevMode: "live",
        }),
      ),
  );
  vi.stubGlobal("fetch", fetchSpy);
  try {
    const routes: string[] = [];
    const client = new InstallationClient(installation, {
      request: async (route) => {
        routes.push(route);
        if (route === "bootstrap") throw new OwnerAccessExpired("Unauthorized");
        throw new Error(`Unexpected route: ${route}`);
      },
      register: { installExecutionEnvironments: async () => {} },
    });
    expect(await client.restoreSession()).toBe(false);
    expect(routes).toEqual(["bootstrap"]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe("/api/installation/owner-access?liveDevFallback=1");
    expect(client.sessionsSupported).toBe(true);
    expect(client.passwordFile).toBe("/installation/owner-password");
    expect(client.liveDevFallbackMode).toBe("live");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("restoreSession falls back to the 3 legacy endpoints when an older coordinator returns 404 for bootstrap", async () => {
  const fetchSpy = vi.fn(
    async () =>
      new Response(
        JSON.stringify({ sessions: true, passwordFile: "/installation/owner-password" }),
      ),
  );
  vi.stubGlobal("fetch", fetchSpy);
  try {
    const routes: string[] = [];
    const connections = {
      installationId: installation.installationId,
      connections: installation.environments.map((environment) => ({
        ...environment,
        password: `${environment.kind}-password`,
      })),
    };
    const client = new InstallationClient(installation, {
      request: async (route) => {
        routes.push(route);
        if (route === "bootstrap") throw new InstallationRouteUnavailable("Not found");
        if (route === "session") return { authenticated: true, expiresAt: null };
        if (route === "connections") return connections;
        throw new Error(`Unexpected route: ${route}`);
      },
      register: { installExecutionEnvironments: async () => {} },
    });
    expect(await client.restoreSession()).toBe(true);
    expect(routes).toEqual(["bootstrap", "session", "connections"]);
    // Subsequent calls skip bootstrap once 404 was observed.
    routes.length = 0;
    expect(await client.restoreSession()).toBe(true);
    expect(routes).toEqual(["session", "connections"]);
  } finally {
    vi.unstubAllGlobals();
  }
});

function bootstrapConnections() {
  return {
    installationId: installation.installationId,
    connections: installation.environments.map((environment) => ({
      ...environment,
      password: `${environment.kind}-password`,
    })),
  };
}

test("a failed first bootstrap leaves session support unknown, so unlock checks it and lock revokes the cookie", async () => {
  const fetchSpy = vi.fn(
    async () =>
      new Response(
        JSON.stringify({ sessions: true, passwordFile: "/installation/owner-password" }),
      ),
  );
  vi.stubGlobal("fetch", fetchSpy);
  try {
    const sent: { route: string; password: string }[] = [];
    const client = new InstallationClient(installation, {
      request: async (route, password) => {
        sent.push({ route, password });
        if (route === "bootstrap") throw new InstallationRequestFailed("Server error", 500);
        if (route === "unlock") return bootstrapConnections();
        if (route === "lock") return { locked: true };
        throw new Error(`Unexpected route: ${route}`);
      },
      register: { installExecutionEnvironments: async () => {} },
    });
    await expect(client.restoreSession()).rejects.toThrow("Server error");
    await client.unlock("owner-secret");
    // Unlock first learned that the coordinator keeps sessions, so no bearer is kept.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(client.sessionsSupported).toBe(true);
    await client.lock();
    expect(sent.map((entry) => entry.route)).toEqual(["bootstrap", "unlock", "lock"]);
    expect(sent[2].password).toBe("");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("unlock refuses while session support cannot be determined", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("network down");
    }),
  );
  try {
    const sent: string[] = [];
    const client = new InstallationClient(installation, {
      request: async (route) => {
        sent.push(route);
        if (route === "bootstrap") throw new TypeError("network down");
        if (route === "unlock") return bootstrapConnections();
        throw new Error(`Unexpected route: ${route}`);
      },
      register: { installExecutionEnvironments: async () => {} },
    });
    await expect(client.restoreSession()).rejects.toThrow("network down");
    await expect(client.unlock("owner-secret")).rejects.toThrow();
    expect(sent).toEqual(["bootstrap"]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("lock asks the coordinator to revoke when session support is unknown and accepts a legacy 404", async () => {
  const sent: string[] = [];
  const client = new InstallationClient(installation, {
    request: async (route) => {
      sent.push(route);
      if (route === "lock") throw new InstallationRouteUnavailable("Not found");
      throw new Error(`Unexpected route: ${route}`);
    },
    register: { installExecutionEnvironments: async () => {} },
  });
  await client.lock();
  expect(sent).toEqual(["lock"]);
});

test("bootstrap reads a missing route only from a 404 or an older coordinator's HTML page, before any success", async () => {
  // Coordinators from before late November answer an unknown POST with the web page itself.
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response("<!doctype html><title>Vorteo</title>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    ),
  );
  try {
    await expect(requestInstallationOwner("bootstrap", "", {})).rejects.toBeInstanceOf(
      InstallationRouteUnavailable,
    );
  } finally {
    vi.unstubAllGlobals();
  }
  // Any other answer that is not JSON is an error, never a missing route.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 204 })),
  );
  try {
    await expect(requestInstallationOwner("bootstrap", "", {})).rejects.not.toBeInstanceOf(
      InstallationRouteUnavailable,
    );
  } finally {
    vi.unstubAllGlobals();
  }
  const routes: string[] = [];
  let missing = false;
  const client = new InstallationClient(installation, {
    request: async (route) => {
      routes.push(route);
      if (route === "bootstrap") {
        if (missing) throw new InstallationRouteUnavailable("Not found");
        return {
          sessions: true,
          passwordFile: null,
          authenticated: true,
          expiresAt: null,
          ...bootstrapConnections(),
        };
      }
      throw new Error(`Unexpected route: ${route}`);
    },
    register: { installExecutionEnvironments: async () => {} },
  });
  expect(await client.restoreSession()).toBe(true);
  missing = true;
  // Support was confirmed, so a later 404 is a lost capability, not an older coordinator.
  await expect(client.restoreSession()).rejects.toBeInstanceOf(InstallationRouteUnavailable);
  expect(routes).toEqual(["bootstrap", "bootstrap"]);
});

test.each(["bootstrap", "boot-status/query"])(
  "a stalled %s read gives up after its deadline instead of holding the controls",
  async (path) => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
          }),
      ),
    );
    try {
      const outcome = requestInstallationOwner(path, "", {}).then(
        () => "answered",
        (error: unknown) =>
          error instanceof InstallationRequestTimedOut ? "gave up" : "other error",
      );
      await vi.advanceTimersByTimeAsync(OWNER_BOOT_READ_TIMEOUT_MS);
      expect(await Promise.race([outcome, Promise.resolve("still waiting")])).toBe("gave up");
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
);

test("bootStatus reads lightweight attention and liveDev status and falls back to null on 404", async () => {
  const routes: string[] = [];
  const connections = {
    installationId: installation.installationId,
    connections: installation.environments.map((environment) => ({
      ...environment,
      password: `${environment.kind}-password`,
    })),
  };
  const liveDev = {
    available: true,
    reason: null,
    mode: "live" as const,
    revision: "rev-2",
    changedAt: "2026-12-15T10:00:00.000Z",
    server: { state: "ready" as const, detail: null },
    checkout: null,
  };
  const client = new InstallationClient(installation, {
    request: async (route) => {
      routes.push(route);
      if (route === "unlock" || route === "connections") return connections;
      if (route === "boot-status/query") {
        return { hasAttention: false, liveDev, futureExtraField: true };
      }
      throw new Error(`Unexpected route: ${route}`);
    },
    register: { installExecutionEnvironments: async () => {} },
  });
  await client.unlock("owner-secret");
  routes.length = 0;

  expect(await client.bootStatus()).toMatchObject({ hasAttention: false, liveDev });
  expect(routes).toEqual(["boot-status/query"]);

  const degradedClient = new InstallationClient(installation, {
    request: async (route) => {
      if (route === "unlock" || route === "connections") return connections;
      if (route === "boot-status/query") {
        return { hasAttention: false, liveDevError: "Live dev status timed out" };
      }
      throw new Error(`Unexpected route: ${route}`);
    },
    register: { installExecutionEnvironments: async () => {} },
  });
  await degradedClient.unlock("owner-secret");
  expect(await degradedClient.bootStatus()).toEqual({
    hasAttention: false,
    liveDevError: "Live dev status timed out",
  });

  const legacyRoutes: string[] = [];
  const legacyClient = new InstallationClient(installation, {
    request: async (route) => {
      legacyRoutes.push(route);
      if (route === "unlock" || route === "connections") return connections;
      if (route === "boot-status/query") throw new InstallationRouteUnavailable("Not found");
      throw new Error(`Unexpected route: ${route}`);
    },
    register: { installExecutionEnvironments: async () => {} },
  });
  await legacyClient.unlock("owner-secret");
  legacyRoutes.length = 0;
  expect(await legacyClient.bootStatus()).toBeNull();
  expect(await legacyClient.bootStatus()).toBeNull();
  expect(legacyRoutes).toEqual(["boot-status/query"]);
});

test("unlock racing with an in-flight restoreSession checks owner-access and does not retain the password", async () => {
  const connections = {
    installationId: installation.installationId,
    connections: installation.environments.map((environment) => ({
      ...environment,
      password: `${environment.kind}-password`,
    })),
  };
  let resolveBootstrap!: (value: unknown) => void;
  const bootstrapPromise = new Promise((resolve) => {
    resolveBootstrap = resolve;
  });
  const sentPasswords: Array<[string, string]> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ sessions: true, passwordFile: "/host/owner-password" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
  try {
    const client = new InstallationClient(installation, {
      request: async (route, password) => {
        sentPasswords.push([route, password]);
        if (route === "bootstrap") return bootstrapPromise;
        if (route === "unlock") return connections;
        if (route === "boot-status/query") return { hasAttention: false, liveDev: null };
        throw new Error(`Unexpected route: ${route}`);
      },
      register: { installExecutionEnvironments: async () => {} },
    });
    const restoring = client.restoreSession();
    await client.unlock("owner-secret");
    await client.bootStatus();
    expect(sentPasswords).toEqual([
      ["bootstrap", ""],
      ["unlock", "owner-secret"],
      ["boot-status/query", ""],
    ]);
    resolveBootstrap({
      sessions: true,
      passwordFile: "/host/owner-password",
      authenticated: true,
      expiresAt: null,
      ...connections,
    });
    expect(await restoring).toBe(false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
