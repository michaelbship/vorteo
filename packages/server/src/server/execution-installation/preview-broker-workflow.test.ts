import { createInstallationServer } from "./server.js";
import { hashDaemonPassword } from "../auth.js";
import pino from "pino";
import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import { InstallationRestarts, type RestartExecutor } from "./restarts.js";
import { parseLifecycleJournal, type LifecycleJob } from "./lifecycle-journal.js";
import { compatibilityProbe } from "./preview-broker-executor.js";
import { memoryDelegationEvidence } from "./delegated-admission.js";
import { assertCoordinatorLifecycleIdle } from "./coordinator-bootstrap.js";
import {
  PreviewBrokerJobSchema,
  type PreviewBrokerJob,
} from "@getpaseo/protocol/preview-broker-maintenance";

function fixture(
  overrides: Partial<RestartExecutor> = {},
  options: {
    now?: () => number;
    policy?: Partial<ConstructorParameters<typeof InstallationRestarts>[3]>;
  } = {},
) {
  let records: LifecycleJob[] = [];
  const journal = {
    read: () => structuredClone(records),
    write: (jobs: LifecycleJob[]) => {
      records = parseLifecycleJournal(jobs);
    },
  };
  const install = vi.fn(async () => "Verified");
  const executor: RestartExecutor = {
    restart: vi.fn(async () => "ready"),
    brokerCompatible: async () => true,
    validateBrokerPlan: async () => {},
    installBroker: install,
    ...overrides,
  };
  const queue = new InstallationRestarts(journal, executor, options.now ?? Date.now, {
    hostRequestsAfter: "2026-01-01T00:00:00.000Z",
    maintenanceRequestsAfter: () => "2026-01-01T00:00:00.000Z",
    authority: () => "a".repeat(64),
    cancellationDelayMs: 0,
    ...options.policy,
  });
  const probe = compatibilityProbe(randomUUID());
  const input = { id: probe.id, plan: probe.plan, reason: "Reviewed trust migration" };
  return {
    journal,
    queue,
    executor,
    install,
    input,
    prepare: () => queue.prepareBroker(input, "host-agent"),
  };
}
function decision(job: PreviewBrokerJob, action: "approve" | "cancel" = "approve") {
  return {
    id: job.id,
    revision: job.revision,
    planSha256: job.planSha256,
    operation: job.operation,
    decision: action,
  };
}

test("lost apply response settles only from an exact committed observation without replay", async () => {
  const installBroker = vi.fn(async () => {
    throw Error("response lost");
  });
  const observeBrokerOutcome = vi.fn(async (job: PreviewBrokerJob) => ({
    kind: "committed" as const,
    id: job.id,
    planSha256: job.planSha256,
    workerPlanSha256: "d".repeat(64),
    commitSha256: "e".repeat(64),
    configSelections: ["candidate", "candidate"] as ["candidate", "candidate"],
    inventorySha256: ["a".repeat(64), "b".repeat(64)],
    reason: "commit-confirmed" as const,
  }));
  const f = fixture({ installBroker, observeBrokerOutcome });
  f.queue.decideBroker(decision(await f.prepare()));
  await f.queue.drain();
  expect(f.queue.listBrokers()[0]!.stage).toBe("recovery_required");
  await f.queue.drain();
  expect(f.queue.listBrokers()[0]!.status).toBe("succeeded");
  expect(f.queue.listBrokers()[0]!.observation?.kind).toBe("committed");
  expect(installBroker).toHaveBeenCalledTimes(1);
  expect(observeBrokerOutcome).toHaveBeenCalledTimes(1);
});

test("precommit held observation retains recovery and never repeats apply", async () => {
  const installBroker = vi.fn(async () => {
    throw Error("worker lost");
  });
  const f = fixture({
    installBroker,
    observeBrokerOutcome: async (job) => ({
      kind: "precommit-held",
      id: job.id,
      planSha256: job.planSha256,
      workerPlanSha256: "d".repeat(64),
      configSelections: ["candidate", "original"],
      inventorySha256: ["a".repeat(64)],
      reason: "commit-absent",
    }),
  });
  f.queue.decideBroker(decision(await f.prepare()));
  await f.queue.drain();
  await f.queue.drain();
  expect(f.queue.listBrokers()[0]!.stage).toBe("recovery_required");
  expect(f.queue.listBrokers()[0]!.observation?.kind).toBe("precommit-held");
  expect(installBroker).toHaveBeenCalledTimes(1);
});

test("foreign observation identity cannot settle an uncertain request", async () => {
  const f = fixture({
    installBroker: async () => {
      throw Error("lost");
    },
    observeBrokerOutcome: async (job) => ({
      kind: "unresolved",
      id: randomUUID(),
      planSha256: job.planSha256,
      workerPlanSha256: "d".repeat(64),
      reason: "evidence-unconfirmed",
    }),
  });
  f.queue.decideBroker(decision(await f.prepare()));
  await f.queue.drain();
  await f.queue.drain();
  expect(f.queue.listBrokers()[0]!.stage).toBe("recovery_required");
  expect(f.queue.listBrokers()[0]!.observation).toBeUndefined();
});

test("manual exact approval dispatches once; daemon policy cannot approve broker trust", async () => {
  const f = fixture();
  const job = await f.prepare();
  await f.queue.drain();
  expect(f.install).not.toHaveBeenCalled();
  for (const change of [
    { revision: randomUUID() },
    { planSha256: "0".repeat(64) },
    { operation: "preview-monitor-replace" },
  ])
    expect(() => f.queue.decideBroker({ ...decision(job), ...change })).toThrow();
  expect(() => f.queue.decide(job.id, job.revision, "approve")).toThrow();
  f.queue.decideBroker(decision(job));
  await f.queue.drain();
  await f.queue.drain();
  expect(f.install).toHaveBeenCalledTimes(1);
  expect(f.queue.listBrokers()[0]?.status).toBe("succeeded");
  expect(f.executor.restart).not.toHaveBeenCalled();
});

test.each(["approved", "revoked"] as const)(
  "the full grant approves a rebind from private evidence after the window, or not once %s",
  async (outcome) => {
    let now = Date.parse("2026-11-07T12:00:00Z");
    let activation: string | null = "2026-01-01T00:00:00.000Z";
    const rebind = memoryDelegationEvidence();
    const f = fixture(
      {},
      {
        now: () => now,
        policy: {
          maintenanceRequestsAfter: () => activation,
          cancellationDelayMs: 30_000,
          brokerDelegationEvidence: { deployment: memoryDelegationEvidence(), rebind },
        },
      },
    );
    const job = await f.prepare();
    // Every durable state of the request, as a coordinator restarted at any write would read it.
    const written: string[] = [];
    const write = f.journal.write;
    f.journal.write = (jobs) => {
      write(jobs);
      const record = f.journal.read().find((item) => item.id === job.id);
      if (record) written.push(PreviewBrokerJobSchema.parse(record).status);
    };
    await f.queue.drain();
    // The strict record stays pending, so an older coordinator waits for the owner.
    const held = PreviewBrokerJobSchema.parse(f.journal.read().find((item) => item.id === job.id));
    expect(held).toMatchObject({ status: "pending", revision: job.revision });
    expect(rebind.get(job.id)).toMatchObject({ requestRevision: job.revision });
    if (outcome === "revoked") activation = null;
    now += 30_000;
    await f.queue.drain();
    await f.queue.drain();
    expect(f.install).toHaveBeenCalledTimes(outcome === "approved" ? 1 : 0);
    expect(f.queue.listBrokers()[0]?.status).toBe(
      outcome === "approved" ? "succeeded" : "rejected",
    );
    expect(rebind.get(job.id)).toBeUndefined();
    // Delegated work is never persisted as approved, which a rollback reader would replay.
    expect(written).not.toContain("approved");
  },
);

test("revoking the full grant while a delegated rebind validates stops it before any write", async () => {
  let now = Date.parse("2026-11-07T12:00:00Z");
  let activation: string | null = "2026-01-01T00:00:00.000Z";
  let dispatching = false;
  const recorded: string[] = [];
  const rebind = memoryDelegationEvidence();
  const f = fixture(
    {
      validateBrokerPlan: async () => {
        if (!dispatching) return;
        // A coordinator that crashed here and rolled back would read this durable record.
        recorded.push(...f.journal.read().map((item) => PreviewBrokerJobSchema.parse(item).status));
        activation = null;
      },
    },
    {
      now: () => now,
      policy: {
        maintenanceRequestsAfter: () => activation,
        cancellationDelayMs: 30_000,
        brokerDelegationEvidence: { deployment: memoryDelegationEvidence(), rebind },
      },
    },
  );
  const job = await f.prepare();
  await f.queue.drain();
  dispatching = true;
  now += 30_000;
  await f.queue.drain();
  // Still pending during validation, so a rolled-back coordinator waits for the owner.
  expect(recorded).toEqual(["pending"]);
  // The grant lapsed during validation: no write, and the next drain cancels it.
  expect(f.install).not.toHaveBeenCalled();
  await f.queue.drain();
  expect(f.install).not.toHaveBeenCalled();
  expect(f.queue.listBrokers()[0]).toMatchObject({ id: job.id, status: "rejected" });
  expect(rebind.get(job.id)).toBeUndefined();
});

test("an owner approval inside the delegated window survives a later revocation", async () => {
  let activation: string | null = "2026-01-01T00:00:00.000Z";
  const rebind = memoryDelegationEvidence();
  const f = fixture(
    {},
    {
      now: () => Date.parse("2026-11-07T12:00:00Z"),
      policy: {
        maintenanceRequestsAfter: () => activation,
        cancellationDelayMs: 30_000,
        brokerDelegationEvidence: { deployment: memoryDelegationEvidence(), rebind },
      },
    },
  );
  await f.prepare();
  await f.queue.drain();
  f.queue.decideBroker(decision(f.queue.listBrokers()[0]!));
  expect(rebind.get(f.queue.listBrokers()[0]!.id)).toBeUndefined();
  activation = null;
  await f.queue.drain();
  expect(f.install).toHaveBeenCalledTimes(1);
});

test("incompatible selected or recovery reader refuses before first journal append", async () => {
  const f = fixture({ brokerCompatible: async () => false });
  await expect(f.prepare()).rejects.toThrow("compatible");
  expect(f.journal.read()).toEqual([]);
});

test("request credentials and duplicate plan identities cannot widen scope", async () => {
  const f = fixture();
  await expect(f.queue.prepareBroker(f.input, "container-agent")).rejects.toThrow("Host access");
  const job = await f.prepare();
  expect((await f.prepare()).id).toBe(job.id);
  await expect(
    f.queue.prepareBroker({ ...f.input, reason: "Changed" }, "host-agent"),
  ).rejects.toThrow("different work");
  expect(() => PreviewBrokerJobSchema.parse({ ...job, delegatedApproval: {} })).toThrow();
});

test("cancel during dispatch validation prevents all effects", async () => {
  const f = fixture();
  const job = await f.prepare();
  f.queue.decideBroker(decision(job));
  f.executor.validateBrokerPlan = async () => {
    f.queue.decideBroker(decision(job, "cancel"));
  };
  await f.queue.drain();
  expect(f.install).not.toHaveBeenCalled();
  expect(f.queue.listBrokers()[0]?.status).toBe("rejected");
});

test("failure after durable dispatch fences maintenance and never replays", async () => {
  const f = fixture({
    installBroker: async () => {
      throw new Error("partial");
    },
  });
  const job = await f.prepare();
  f.queue.decideBroker(decision(job));
  await f.queue.drain();
  expect(f.queue.listBrokers()[0]?.stage).toBe("recovery_required");
  expect(() => assertCoordinatorLifecycleIdle(f.journal.read())).toThrow();
  const resumed = new InstallationRestarts(f.journal, f.executor);
  await resumed.drain();
  expect(resumed.listBrokers()[0]?.stage).toBe("recovery_required");
  expect(f.executor.restart).not.toHaveBeenCalled();
});

test("running journal survives reload as recovery required without execution", async () => {
  const f = fixture();
  const job = await f.prepare();
  f.journal.write([{ ...job, status: "running", stage: "dispatch_pending" }]);
  const resumed = new InstallationRestarts(f.journal, f.executor);
  await resumed.drain();
  expect(resumed.listBrokers()[0]?.stage).toBe("recovery_required");
  expect(f.install).not.toHaveBeenCalled();
});

test("compatibility is rechecked after approval", async () => {
  const f = fixture();
  const job = await f.prepare();
  f.queue.decideBroker(decision(job));
  f.executor.brokerCompatible = async () => false;
  await f.queue.drain();
  expect(f.queue.listBrokers()[0]?.status).toBe("failed");
  expect(f.install).not.toHaveBeenCalled();
});

// The real Host settings journal requires POSIX directory fsync. Pure workflow
// cases above remain portable and continue running on Windows.
const posixTest = test.skipIf(process.platform === "win32");
posixTest(
  "real HTTP routes isolate Host request access from owner-only exact buttons",
  async () => {
    const { mkdtemp, mkdir, rm, writeFile, realpath, readFile, stat, chmod } =
      await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { createHash } = await import("node:crypto");
    const dir = await realpath(await mkdtemp(path.join(tmpdir(), "monitor-http-")));
    await writeFile(path.join(dir, "index.html"), "<html><head></head></html>");
    const digest = (s: string) => createHash("sha256").update(s).digest("hex");
    const installationId = randomUUID();
    const install = vi.fn(async () => "verified monitor");
    const config: import("./config.js").InstallationConfig = {
      public: {
        version: 1,
        installationId,
        origin: "https://owner.example.test",
        environments: [
          { kind: "host", serverId: "host", endpoint: "host.example.test", useTls: true },
          { kind: "container", serverId: "dev", endpoint: "dev.example.test", useTls: true },
        ],
      },
      listenPort: 6770,
      webDistDir: dir,
      stateDir: dir,
      ownerPasswordHash: hashDaemonPassword("owner"),
      hostAgentTokenHash: digest("host"),
      containerAgentTokenHash: digest("guest"),
      host: {
        endpoint: "127.0.0.1:6771",
        password: "host-pass",
        launchdService: "gui/501/local.vorteo.test.host",
      },
      container: { endpoint: "127.0.0.1:6768", password: "dev-pass" },
    };
    const app = createInstallationServer(
      config,
      {
        restart: async () => {
          throw Error("No daemon restart");
        },
        brokerCompatible: async () => true,
        validateBrokerPlan: async () => {},
        installBroker: install,
      },
      pino({ level: "silent" }),
    );
    const listener = app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => listener.once("listening", r));
    const address = listener.address();
    if (!address || typeof address === "string") throw Error("Missing test address");
    config.listenPort = address.port;
    let ownerCookie: string | undefined;
    const request = (
      route: string,
      token?: string,
      body?: unknown,
      origin = `http://127.0.0.1:${address.port}`,
    ) => {
      const headers: Record<string, string> = { origin, "content-type": "application/json" };
      if (token === "owner" && ownerCookie) headers.cookie = ownerCookie;
      else if (token) headers.authorization = `Bearer ${token}`;
      return fetch(`http://127.0.0.1:${address.port}/api/installation/${route}`, {
        method: body === undefined ? "GET" : "POST",
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    };
    try {
      const unlocked = await request("owner/unlock", "owner", {});
      expect(unlocked.status).toBe(200);
      ownerCookie = unlocked.headers.get("set-cookie")?.split(";")[0];
      expect(ownerCookie).toBeTruthy();
      const probe = compatibilityProbe(installationId);
      const input = { id: probe.id, reason: "Broker trust migration", plan: probe.plan };
      expect((await request("broker-rebind-requests", "guest", input)).status).toBe(401);
      expect((await request("owner/broker-rebinds/query", "host", {})).status).toBe(401);
      const deploymentDecision = {
        operation: "preview-broker-consumer-deployment",
        id: randomUUID(),
        revision: randomUUID(),
        planSha256: "a".repeat(64),
        decision: "approve",
      };
      expect(
        (await request("owner/broker-deployments/decision", "host", deploymentDecision)).status,
      ).toBe(401);
      expect(
        (
          await request(
            "owner/broker-deployments/decision",
            "owner",
            deploymentDecision,
            "https://foreign.example.test",
          )
        ).status,
      ).toBe(403);
      const missingDeployment = await request(
        "owner/broker-deployments/decision",
        "owner",
        deploymentDecision,
      );
      expect(missingDeployment.status).toBe(409);
      expect(await missingDeployment.json()).toEqual({
        error: "Deployment request is not retained",
      });
      const capability = await (await request("capabilities", "host")).json();
      expect(capability.previewBroker).toEqual({ available: true, ownerApprovalRequired: true });
      const guestCapability = await (await request("capabilities", "guest")).json();
      expect(guestCapability.previewBroker.available).toBe(false);
      const submitted = await request("broker-rebind-requests", "host", input);
      const releasePath = "owner/preview-reservations/release";
      for (const agent of ["host", "guest"] as const) {
        expect((await request(releasePath, agent, {})).status).toBe(401);
      }
      expect((await request(releasePath, "owner", {}, "https://foreign.example.test")).status).toBe(
        403,
      );
      expect((await request(releasePath, "owner", {})).status).toBe(400);
      const reservation = {
        workspaceId: "wks_fixture",
        service: "preview",
        cwd: dir,
        fingerprint: digest(JSON.stringify({ type: "service" })),
        origin: "https://fixture.example.ts.net:45000",
        generation: randomUUID(),
        stoppedAt: 123,
      };
      expect(
        (await request(releasePath, "owner", { decision: "release", reservation })).status,
      ).toBe(409);
      const nativeConfig = path.join(dir, "host-config.json");
      const guestConfig = path.join(dir, "guest.json");
      const channel = path.join(dir, "channel");
      const channelIdentities: Record<string, number[]> = {};
      for (const name of ["", "origins", "inbox", "receipts"]) {
        const directory = path.join(channel, name);
        await mkdir(directory);
        const info = await stat(directory);
        channelIdentities[name] = [info.dev, info.ino];
      }
      await writeFile(
        nativeConfig,
        JSON.stringify({
          runtime: "native",
          deployment: dir,
          daemonHome: dir,
          channel,
          channelIdentities,
          portStart: 45000,
          portEnd: 45099,
          workspacePolicy: "registered",
          nodeId: "fixture",
          hostname: "fixture.example.ts.net",
          packetFilterHash: digest("[]"),
          cliCommand: ["/fixture/cli"],
          tailscale: "/fixture/tailscale",
        }),
      );
      await writeFile(guestConfig, "{}");
      await writeFile(path.join(dir, "https-broker.lock"), "", { mode: 0o600 });
      await writeFile(
        path.join(dir, "paseo.pid"),
        JSON.stringify({ pid: 101, listen: "127.0.0.1:45001" }),
      );
      await writeFile(
        path.join(dir, "paseo.json"),
        JSON.stringify({ scripts: { preview: { type: "service" } } }),
      );
      const key = "wks_fixture.preview";
      const ledger = path.join(dir, "https-broker-ledger.json");
      await writeFile(
        ledger,
        JSON.stringify({
          entries: {
            [key]: {
              ...reservation,
              frontend: 45000,
              desired: "stopped",
              status: "stopped",
            },
          },
          requests: {},
        }),
        { mode: 0o600 },
      );
      const pin = async (name: string, source: string) => {
        const file = path.join(dir, name);
        await writeFile(file, source, { mode: 0o600 });
        return { path: file, sha256: digest(source) };
      };
      const production = async (name: string) =>
        pin(
          name,
          await readFile(
            new URL(`../../../../../docker/tailscale/${name}`, import.meta.url),
            "utf8",
          ),
        );
      const hostConfig = await production("host_config.py");
      const identity = await production("channel_identity.py");
      const consumer = await production("https_broker.py");
      // Both Python processes run the pinned broker bytes. Supply only the macOS process
      // identity, daemon CLI and Tailscale observations they would normally read.
      const python = await pin(
        "fixture-python",
        `#!/usr/bin/python3 -I
import ctypes, json, os, runpy, subprocess, sys
from pathlib import Path
root = str(Path(__file__).parent)
def proc_pidinfo(pid, flavor, arg, pointer, size):
    info = pointer._obj
    info.pid = pid
    info.uid = info.ruid = info.svuid = os.getuid()
    return size
class Libproc:
    proc_pidinfo = staticmethod(proc_pidinfo)
def library(name, **kwargs):
    assert name == '/usr/lib/libproc.dylib'
    return Libproc()
ctypes.CDLL = library
def command(argv, **kwargs):
    replies = {
        ('/fixture/tailscale', 'status', '--json'): {'Self': {'ID': 'fixture', 'DNSName': 'fixture.example.ts.net.'}},
        ('/fixture/tailscale', 'debug', 'netmap'): {'PacketFilter': []},
        ('/fixture/tailscale', 'serve', 'status', '--json'): {},
        ('/fixture/cli', '--home', root, 'workspace', 'ls', '--json'): [{'workspaceId':'wks_fixture','cwd':root,'isolation':'local'}],
        ('/fixture/cli', '--home', root, 'script', 'ls', '--workspace', 'wks_fixture', '--json'): [{'scriptName':'preview','type':'service','lifecycle':'stopped'}],
        ('/fixture/cli', '--home', root, 'terminal', 'ls', '--workspace', 'wks_fixture', '--json'): [],
    }
    if argv == ['/usr/sbin/lsof','-nP','-a','-iTCP:45001','-sTCP:LISTEN','-Fpn']:
        output = b'p101\\nn127.0.0.1:45001\\n'
    else:
        output = json.dumps(replies[tuple(argv)]).encode()
    return subprocess.CompletedProcess(argv, 0, stdout=output)
subprocess.run = command
assert sys.argv[1:3] == ['-I','-B']
if sys.argv[3] == '-c':
    exec(sys.argv[4], {'__name__': '__main__'})
else:
    sys.argv = sys.argv[3:]
    runpy.run_path(sys.argv[0], run_name='__main__')
`,
      );
      await chmod(python.path, 0o700);
      config.previewBroker = {
        configPaths: [nativeConfig, guestConfig],
        consumerFiles: [identity, hostConfig, consumer],
        python,
        worker: consumer,
        identityModule: identity,
        evidenceRoot: dir,
        docker: "/fixture/docker",
        socket: "/fixture/socket",
        containerId: "0".repeat(64),
        recovery: { node: consumer, journal: consumer, queue: consumer, configModule: consumer },
      };
      config.deployment = { installRoot: dir, sourceDirectory: dir, hostHome: dir };
      const mounts = vi
        .spyOn(
          await import("./coordinator-bootstrap-host.js"),
          "inspectBootstrapWritableMountRoots",
        )
        .mockResolvedValue([dir]);
      try {
        const release = { decision: "release", reservation };
        expect((await request(releasePath, "owner", release)).status).toBe(409);
        mounts.mockResolvedValue([]);
        config.deployment.hostHome = "/different";
        expect((await request(releasePath, "owner", release)).status).toBe(409);
        config.deployment.hostHome = dir;
        const { monitorCommand } = await import("./preview-monitor-executor.js");
        const retire = () =>
          monitorCommand({
            executable: python.path,
            args: ["-I", "-B", consumer.path, "retire-reservation"],
            input: JSON.stringify(reservation),
          });
        expect(
          (
            await request(releasePath, "owner", {
              decision: "release",
              reservation: { ...reservation, fingerprint: digest("different") },
            })
          ).status,
        ).toBe(409);
        await expect(retire()).rejects.toThrow();
        expect((await request(releasePath, "owner", release)).status).toBe(200);
        expect(JSON.parse(await retire())).toEqual(reservation);
        const retired = JSON.parse(await readFile(ledger, "utf8"));
        expect(retired.entries).toEqual({});
        expect(retired.retiredStops[key]).toBe(reservation.stoppedAt);
      } finally {
        mounts.mockRestore();
        delete config.previewBroker;
        delete config.deployment;
      }
      expect(submitted.status).toBe(201);
      const job = (await submitted.json()) as PreviewBrokerJob;
      expect(job.stage).toBe("prepared");
      const summary = await (await request("restart-summary")).json();
      expect(summary.previewBroker.requested).toBe(1);
      expect(summary).not.toHaveProperty("jobs");
      expect((await request(`broker-rebind-requests/${job.id}`, "guest")).status).toBe(401);
      expect((await request("owner/broker-rebinds/decision", "host", decision(job))).status).toBe(
        401,
      );
      expect(
        (
          await request(
            "owner/broker-rebinds/decision",
            "owner",
            decision(job),
            "https://foreign.example.test",
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await request("owner/broker-rebinds/decision", "owner", {
            ...decision(job),
            revision: randomUUID(),
          })
        ).status,
      ).toBe(409);
      expect(install).not.toHaveBeenCalled();
      const approved = await request("owner/broker-rebinds/decision", "owner", decision(job));
      expect(approved.status).toBe(200);
      await app.drainRestarts();
      expect(install).toHaveBeenCalledTimes(1);
      expect(
        (await (await request(`broker-rebind-requests/${job.id}`, "host")).json()).status,
      ).toBe("succeeded");
    } finally {
      await new Promise<void>((resolve, reject) =>
        listener.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        }),
      );
      await rm(dir, { recursive: true, force: true });
    }
  },
);
