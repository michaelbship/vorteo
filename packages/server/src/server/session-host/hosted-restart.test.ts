import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, expect, test } from "vitest";
import { ensureAgentLoaded } from "../agent/agent-loading.js";
import { AgentManager } from "../agent/agent-manager.js";
import { NativeSessionBusyError } from "../agent/native-session-busy.js";
import type { AgentClient, AgentSession, AgentTimelineItem } from "../agent/agent-sdk-types.js";
import { AgentStorage } from "../agent/agent-storage.js";
import {
  CONTROLLED_SESSION_CAPABILITIES,
  ControlledSession,
} from "../test-utils/controlled-provider-session.js";
import { createAppliedSeqStore, type AppliedSeqStore } from "./applied-store.js";
import { loadAdoptedAgents, planHostedStartup } from "./boot-attach.js";
import {
  connectSessionHost,
  SessionHostClientError,
  type HostedSession,
  type SessionHostClient,
} from "./client.js";
import { createSessionHostConnector, type SessionHostConnector } from "./connector.js";
import { createHostedAgentClient, type HostedAdoption } from "./hosted-agent-client.js";
import { startHostedIdleRelease } from "./idle-release.js";
import {
  rotateSessionHostToken,
  sessionHostPaths,
  type SessionHostAuditRecord,
  type SessionHostPaths,
} from "./host-files.js";
import { startSessionHost, type SessionHost } from "./host.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { buildProviderRegistry } from "../agent/provider-registry.js";
import { createProviderSessionFactory } from "./provider-sessions.js";

const logger = pino({ level: process.env.DEBUG_HOSTED ? "debug" : "silent" });
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function controlledClient(sessions: ControlledSession[]): AgentClient {
  return {
    provider: "claude",
    capabilities: CONTROLLED_SESSION_CAPABILITIES,
    async createSession(config) {
      const session = new ControlledSession(config);
      sessions.push(session);
      return session;
    },
    async resumeSession(_handle, overrides) {
      const session = new ControlledSession({ provider: "claude", cwd: "/", ...overrides });
      sessions.push(session);
      return session;
    },
    async fetchCatalog() {
      return { models: [], modes: [] };
    },
    async isAvailable() {
      return true;
    },
  };
}

/** The session host, independent of any worker, as it runs under launchd. */
async function startHost(
  paths: SessionHostPaths,
  sessions: ControlledSession[],
  audit: SessionHostAuditRecord[] = [],
) {
  const token = await rotateSessionHostToken(paths);
  const host: SessionHost = await startSessionHost({
    socketPath: paths.socketPath,
    token,
    mcpToken: "host-mcp-token",
    openSession: createProviderSessionFactory({
      logger,
      createClient: () => controlledClient(sessions),
    }),
    audit: (record) => audit.push(record),
  });
  cleanups.push(() => host.close());
  return host;
}

interface Worker {
  manager: AgentManager;
  /** Continuations the fallback queued, by agent. */
  continued: string[];
  /** What each queued continuation says was interrupted: a turn or background work. */
  interrupted: Map<string, string>;
  storage: AgentStorage;
  applied: AppliedSeqStore;
  routing: Parameters<typeof planHostedStartup>[0]["routing"];
  /** Local sessions: none should exist while the host is running. */
  local: ControlledSession[];
  /** Simulates the worker process dying: its connection drops and it can never reconnect. */
  crash(): void;
  /**
   * While true, the host is alive but this worker cannot reach it, as with a stalled host:
   * connecting fails and the current connection is dropped.
   */
  setUnreachable(unreachable: boolean): void;
}

/** One daemon worker over a shared home, the way consecutive workers share PASEO_HOME. */
function startWorker(
  home: string,
  paths: SessionHostPaths,
  settings: { enabled?: boolean } = {},
): Worker {
  const storage = new AgentStorage(join(home, "agents"), logger);
  const real = createSessionHostConnector({ paths, logger, retryAfterMs: 0 });
  let dead = false;
  let unreachable = false;
  const connector: SessionHostConnector = {
    connect: async (options) => (dead || unreachable ? null : real.connect(options)),
    current: () => (dead || unreachable ? null : real.current()),
    present: () => real.present(),
    hostState: () => real.hostState(),
    upgradePending: () => real.upgradePending!(),
    knownMcpTokens: () => real.knownMcpTokens(),
    close: () => real.close(),
  };
  cleanups.push(() => real.close());
  // A crashed process writes nothing more: its record stays for the next worker to judge.
  const realApplied = createAppliedSeqStore(paths);
  const applied: AppliedSeqStore = {
    read: (agentId) => realApplied.read(agentId),
    list: () => realApplied.list(),
    write: (agentId, record) => (dead ? Promise.resolve() : realApplied.write(agentId, record)),
    remove: (agentId) => (dead ? Promise.resolve() : realApplied.remove(agentId)),
    readOwner: (agentId) => realApplied.readOwner(agentId),
    listOwners: () => realApplied.listOwners(),
    addOwner: (agentId, hostId, account) =>
      dead ? Promise.resolve() : realApplied.addOwner(agentId, hostId, account),
    confirmOwner: (agentId, hostId, account) =>
      dead ? Promise.resolve() : realApplied.confirmOwner(agentId, hostId, account),
    removeOwner: (agentId, only) =>
      dead ? Promise.resolve() : realApplied.removeOwner(agentId, only),
  };
  const routing: Parameters<typeof planHostedStartup>[0]["routing"] = {
    connector,
    isEnabled: () => settings.enabled ?? true,
    logger,
    // A dead worker must not give the turn up while the test runs; its timers never hold exit.
    reattach: { windowMs: 120_000, initialDelayMs: 50, maxDelayMs: 200 },
    applied,
    adoptions: new Map<string, HostedAdoption>(),
  };
  const local: ControlledSession[] = [];
  const claude = createHostedAgentClient({ inner: controlledClient(local), routing });
  const manager = new AgentManager({ clients: { claude }, registry: storage, logger });
  // The parts of the message queue the restart and loss paths use.
  const continued: string[] = [];
  const interrupted = new Map<string, string>();
  manager.setMessageQueueControl({
    pause: async () => {},
    wake: () => {},
    read: async () => ({ paused: false, items: [] }),
    acceptedHistory: async () => [],
    recordProviderMessageId: async () => {},
    reconcileHistory: async () => {},
    suppressHistoryRestoration: () => {},
    queueRestartContinuation: async () => {},
    queueHostedSessionContinuation: async (agentId, _cause, kind = "turn") => {
      continued.push(agentId);
      interrupted.set(agentId, kind);
    },
  } as unknown as Parameters<AgentManager["setMessageQueueControl"]>[0]);
  routing.onSessionLost = (agentId, loss) => {
    void manager.continueAfterHostedSessionLoss(agentId, loss);
  };
  return {
    manager,
    continued,
    interrupted,
    storage,
    applied,
    routing,
    local,
    crash() {
      dead = true;
      real.current()?.close();
    },
    setUnreachable(value) {
      unreachable = value;
      if (value) real.current()?.close();
    },
  };
}

/**
 * All assistant text in order. Adjacent chunks merge into one row by design, so the joined text
 * is the precise check: a replayed duplicate would repeat a chunk.
 */
function assistantText(timeline: AgentTimelineItem[]): string {
  return timeline
    .flatMap((item) => (item.type === "assistant_message" ? [item.text] : []))
    .join("");
}

async function restart(home: string, paths: SessionHostPaths): Promise<Worker> {
  const next = startWorker(home, paths);
  const plan = await planHostedStartup({ routing: next.routing, agents: next.storage, logger });
  await loadAdoptedAgents({
    routing: next.routing,
    adopted: plan.adopted,
    loadAgent: (agentId) =>
      ensureAgentLoaded(agentId, {
        agentManager: next.manager,
        agentStorage: next.storage,
        logger,
      }),
    logger,
  });
  return next;
}

async function hostedLastSeq(paths: SessionHostPaths, agentId: string): Promise<number> {
  const token = await import("./host-files.js").then((files) => files.readSessionHostToken(paths));
  const probe = await connectSessionHost({ socketPath: paths.socketPath, token });
  try {
    return (await probe.list()).find((session) => session.sessionId === agentId)?.lastSeq ?? -1;
  } finally {
    probe.close();
  }
}

/** How many sessions the host runs, asked over its own socket. */
async function hostedSessionCount(paths: SessionHostPaths): Promise<number> {
  const token = await import("./host-files.js").then((files) => files.readSessionHostToken(paths));
  const probe = await connectSessionHost({ socketPath: paths.socketPath, token });
  try {
    return (await probe.list()).length;
  } finally {
    probe.close();
  }
}

async function runningAgent(worker: Worker, cwd: string) {
  const agent = await worker.manager.createAgent(
    { provider: "claude", cwd, model: "claude-haiku" },
    undefined,
    { workspaceId: undefined },
  );
  void (async () => {
    for await (const _event of worker.manager.streamAgent(agent.id, "long task")) {
      // The first worker never sees this turn end.
    }
  })().catch(() => {});
  await expect.poll(() => worker.manager.getAgent(agent.id)?.lifecycle).toBe("running");
  return agent;
}

/** Waits until the worker has durably recorded every event the host has logged so far. */
async function settled(worker: Worker, paths: SessionHostPaths, agentId: string): Promise<void> {
  await expect
    .poll(async () => (await worker.applied.read(agentId))?.lastAppliedSeq, { timeout: 5_000 })
    .toBe(await hostedLastSeq(paths, agentId));
  await worker.storage.flush();
}

test("a worker that dies mid-turn is replaced and the new worker finishes the turn with the same timeline", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");

  const first = startWorker(home, paths);
  const agent = await runningAgent(first, workdir);
  const provider = providers[0]!;
  provider.text("first");
  provider.text("second");
  await expect.poll(() => assistantText(first.manager.getTimeline(agent.id))).toBe("firstsecond");
  await settled(first, paths, agent.id);

  first.crash();
  provider.text("while no worker is attached");

  const second = await restart(home, paths);
  await expect
    .poll(() => assistantText(second.manager.getTimeline(agent.id)))
    .toBe("firstsecondwhile no worker is attached");
  expect(second.manager.getAgent(agent.id)?.lifecycle).toBe("running");

  provider.text("after the restart");
  provider.complete();
  await expect.poll(() => second.manager.getAgent(agent.id)?.lifecycle).toBe("idle");
  const timeline = second.manager.getTimeline(agent.id);
  expect(assistantText(timeline)).toBe("firstsecondwhile no worker is attachedafter the restart");
  expect(timeline.filter((item) => item.type === "error")).toEqual([]);
  expect(providers).toHaveLength(1);
  expect([...first.local, ...second.local]).toEqual([]);
  await expect
    .poll(async () => (await second.applied.read(agent.id))?.lastAppliedSeq)
    .toBe(await hostedLastSeq(paths, agent.id));
});

test("startup adoption restores background work without a fresh provider event", async () => {
  const home = scratch("hosted-restart-background-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  await startHost(paths, providers);
  const first = startWorker(home, paths);
  const agent = await runningAgent(first, scratch("hosted-restart-work-"));
  const provider = providers[0]!;
  const running = {
    id: "watch",
    kind: "monitor",
    status: "running",
    title: "Watch the build",
    startedAt: "2026-12-12T08:00:00.000Z",
  };
  Object.assign(provider, { getBackgroundWork: () => [running] });
  provider.canStopRuntime = async () => false;
  provider.emit({ type: "background_work", provider: "claude", items: [running] });
  provider.complete();
  await expect.poll(() => first.manager.getAgent(agent.id)?.lifecycle).toBe("idle");
  await settled(first, paths, agent.id);
  const beforeRestart = first.manager.getAgent(agent.id)?.updatedAt;

  first.crash();
  const second = await restart(home, paths);
  await expect.poll(() => second.manager.getAgent(agent.id)?.backgroundWork).toEqual([running]);
  expect(second.manager.getAgent(agent.id)?.updatedAt).toEqual(beforeRestart);
  expect(providers).toHaveLength(1);
});

test("a permission asked before the restart is shown once and answered by the new worker", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");

  const first = startWorker(home, paths);
  const agent = await runningAgent(first, workdir);
  const provider = providers[0]!;
  const answer = provider.requestPermission("perm-1");
  await expect
    .poll(() => [...(first.manager.getAgent(agent.id)?.pendingPermissions.keys() ?? [])])
    .toEqual(["perm-1"]);
  await settled(first, paths, agent.id);
  first.crash();

  const second = await restart(home, paths);
  await expect
    .poll(() => [...(second.manager.getAgent(agent.id)?.pendingPermissions.keys() ?? [])])
    .toEqual(["perm-1"]);
  await second.manager.respondToPermission(agent.id, "perm-1", { behavior: "allow" });
  expect(await answer).toEqual({ behavior: "allow" });
  provider.complete();
  await expect.poll(() => second.manager.getAgent(agent.id)?.lifecycle).toBe("idle");
  expect(second.manager.getAgent(agent.id)?.pendingPermissions.size).toBe(0);
});

test("a turn that finished while no worker was attached is adopted so its last output reaches the timeline", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");

  const first = startWorker(home, paths);
  const agent = await runningAgent(first, workdir);
  const provider = providers[0]!;
  provider.text("first");
  await expect.poll(() => assistantText(first.manager.getTimeline(agent.id))).toBe("first");
  await settled(first, paths, agent.id);
  first.crash();

  // The turn ends during the gap, as under a long Host update: nobody applied these events.
  provider.text("the end");
  provider.complete();

  const second = await restart(home, paths);
  // Idle, yet adopted rather than closed: the unapplied tail is what the agent would otherwise lose.
  await expect.poll(() => second.manager.getAgent(agent.id)?.lifecycle).toBe("idle");
  expect(assistantText(second.manager.getTimeline(agent.id))).toBe("firstthe end");
  expect(second.manager.getTimeline(agent.id).filter((item) => item.type === "error")).toEqual([]);
  expect(providers).toHaveLength(1);
  expect(provider.closed).toBe(false);
  expect([...first.local, ...second.local]).toEqual([]);
});

test.each(["turn", "permission"])(
  "stale idle selection preserves a later %s on B while A closes",
  async (busy) => {
    const home = scratch("hosted-stale-idle-");
    const paths = sessionHostPaths(home);
    const providers: ControlledSession[] = [];
    await startHost(paths, providers);
    const worker = startWorker(home, paths);
    const cwd = scratch("hosted-stale-work-");
    const a = await runningAgent(worker, cwd);
    const b = await runningAgent(worker, cwd);
    providers[0]!.complete();
    providers[1]!.complete();
    await expect.poll(() => worker.manager.getAgent(a.id)?.lifecycle).toBe("idle");
    await expect.poll(() => worker.manager.getAgent(b.id)?.lifecycle).toBe("idle");
    const release = startHostedIdleRelease({
      manager: {
        listAgents: () => worker.manager.listAgents(),
        closeAgent: async (id, options) => {
          if (id === a.id) {
            // B was already selected. Change authoritative provider state before closing B.
            if (busy === "turn") await providers[1]!.startTurn("new task");
            else void providers[1]!.requestPermission("blocking-approval");
          }
          await worker.manager.closeAgent(id, options);
        },
      },
      connector: { upgradePending: async () => true },
      logger,
      idleMs: 0,
    });
    cleanups.push(() => release.stop());
    expect(await release.runOnce()).toEqual([a.id]);
    expect(worker.manager.getAgent(b.id)?.id).toBe(b.id);
    expect(providers[1]!.closed).toBe(false);
    if (busy === "permission") {
      await expect
        .poll(() => [...(worker.manager.getAgent(b.id)?.pendingPermissions.keys() ?? [])])
        .toEqual(["blocking-approval"]);
    } else {
      await expect.poll(() => worker.manager.getAgent(b.id)?.activeTurnId).not.toBeNull();
    }
    expect(await hostedSessionCount(paths)).toBe(1);
    // Explicit close retains its existing forceful semantics.
    await worker.manager.closeAgent(b.id);
    expect(providers[1]!.closed).toBe(true);
  },
);

test("while the host waits to upgrade, the worker releases idle hosted sessions and the agent resumes on demand", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");

  const worker = startWorker(home, paths);
  const agent = await runningAgent(worker, workdir);
  providers[0]!.complete();
  await expect.poll(() => worker.manager.getAgent(agent.id)?.lifecycle).toBe("idle");
  await settled(worker, paths, agent.id);
  const release = startHostedIdleRelease({
    manager: worker.manager,
    connector: worker.routing.connector,
    logger,
    idleMs: 0,
  });
  cleanups.push(() => release.stop());

  // No upgrade pending: a warm idle session stays hosted.
  expect(await release.runOnce()).toEqual([]);
  expect(await hostedSessionCount(paths)).toBe(1);

  const questions = await worker.manager.mutateQuestions(agent.id, {
    operation: "ask",
    id: "04a035e4-a7f7-4ca7-9329-970a6bedb50a",
    question: "Which follow-up should run next?",
    why: "The completed turn left an asynchronous choice.",
    recommendedDefault: "Keep the current choice.",
  });
  // The host marks an upgrade: the idle session is released and the host has nothing left to run.
  writeFileSync(paths.upgradeMarkerPath, "{}", { mode: 0o600 });
  expect(await release.runOnce()).toEqual([agent.id]);
  expect(providers[0]!.closed).toBe(true);
  expect(await hostedSessionCount(paths)).toBe(0);
  // The agent is unloaded, like an idle agent closed at startup, and waits for a prompt.
  expect(worker.manager.getAgent(agent.id)).toBeNull();
  expect((await worker.storage.get(agent.id))?.questions).toEqual(questions);

  // A prompt resumes the agent on a fresh session, hosted again.
  await ensureAgentLoaded(agent.id, {
    agentManager: worker.manager,
    agentStorage: worker.storage,
    logger,
  });
  expect(worker.manager.getAgent(agent.id)?.questions).toEqual(questions);
  expect(providers).toHaveLength(2);
  expect(worker.local).toEqual([]);
  expect(await hostedSessionCount(paths)).toBe(1);
});

test("an idle hosted session is closed at startup and its agent resumes on demand", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");

  const first = startWorker(home, paths);
  const agent = await runningAgent(first, workdir);
  providers[0]!.complete();
  await expect.poll(() => first.manager.getAgent(agent.id)?.lifecycle).toBe("idle");
  await settled(first, paths, agent.id);
  // An idle thread whose background watcher survives the daemon restart in the host.
  const watching = await runningAgent(first, workdir);
  providers[1]!.canStopRuntime = async () => false;
  providers[1]!.complete();
  await expect.poll(() => first.manager.getAgent(watching.id)?.lifecycle).toBe("idle");
  await settled(first, paths, watching.id);
  // An idle thread whose check never answers, as with a wedged provider.
  const wedged = await runningAgent(first, workdir);
  providers[2]!.canStopRuntime = () => new Promise<boolean>(() => {});
  providers[2]!.complete();
  await expect.poll(() => first.manager.getAgent(wedged.id)?.lifecycle).toBe("idle");
  await settled(first, paths, wedged.id);
  first.crash();

  const second = startWorker(home, paths);
  const started = Date.now();
  const plan = await planHostedStartup({
    routing: second.routing,
    agents: second.storage,
    logger,
    checks: { deadlineMs: 1_000 },
  });
  // The hung check ends at the 1-second deadline, well under the 10-second bound on one check.
  expect(Date.now() - started).toBeLessThan(5_000);
  // The watcher's session is kept for its agent to adopt, with no prompt, and so is the one still
  // unanswered at the deadline, which does not hold startup; the other is closed.
  expect(plan).toMatchObject({ adopted: [watching.id, wedged.id], closed: [agent.id], lost: [] });
  expect(providers[0]!.closed).toBe(true);
  expect(providers[1]!.closed).toBe(false);
  expect(providers[2]!.closed).toBe(false);
  expect(second.continued).toEqual([]);
  expect(await second.applied.read(agent.id)).toBeNull();

  await ensureAgentLoaded(agent.id, {
    agentManager: second.manager,
    agentStorage: second.storage,
    logger,
  });
  expect(providers).toHaveLength(4);
});

test("sessions of a host that restarted are reported lost so the fallback can resume them", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  const host = await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");

  const first = startWorker(home, paths);
  const agent = await runningAgent(first, workdir);
  providers[0]!.text("before the host stopped");
  await settled(first, paths, agent.id);
  first.crash();
  await host.close();
  await startHost(paths, providers);

  const second = startWorker(home, paths);
  const plan = await planHostedStartup({ routing: second.routing, agents: second.storage, logger });
  expect(plan).toMatchObject({ adopted: [], lost: [agent.id], hostReachable: true });
  expect(await second.applied.read(agent.id)).toBeNull();
});

test("a graceful restart leaves the hosted turn running: no wrap-up request, detach, then takeover", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  const audit: SessionHostAuditRecord[] = [];
  await startHost(paths, providers, audit);
  const workdir = scratch("hosted-restart-work-");

  const first = startWorker(home, paths);
  const agent = await runningAgent(first, workdir);
  const provider = providers[0]!;
  provider.text("working");
  await expect.poll(() => assistantText(first.manager.getTimeline(agent.id))).toBe("working");

  // The restart drain neither counts nor steers a durably hosted turn.
  expect(first.manager.getRestartImpact().agents).toEqual([]);
  expect(first.manager.beginRestartDrain("restart-1")).toBe(true);
  expect(first.manager.getTimeline(agent.id).some((item) => item.type === "notification")).toBe(
    false,
  );

  // Shutdown detaches instead of closing; the provider keeps running.
  await settled(first, paths, agent.id);
  expect(await first.manager.detachDurableSessions()).toBe(1);
  await first.manager.closeAgent(agent.id);
  expect(provider.closed).toBe(false);
  // The host records the handoff rather than inferring it from the connection ending.
  await expect
    .poll(() => audit.some((entry) => entry.event === "released" && entry.sessionId === agent.id))
    .toBe(true);
  first.crash();

  provider.text(" through the restart");
  const second = await restart(home, paths);
  await expect
    .poll(() => assistantText(second.manager.getTimeline(agent.id)))
    .toBe("working through the restart");
  provider.complete();
  await expect.poll(() => second.manager.getAgent(agent.id)?.lifecycle).toBe("idle");
  expect(second.continued).toEqual([]);
  expect(providers).toHaveLength(1);
});

test("loading an agent the host still runs takes it over even without startup planning", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");

  const first = startWorker(home, paths);
  const agent = await runningAgent(first, workdir);
  providers[0]!.text("before");
  await settled(first, paths, agent.id);
  first.crash();

  const second = startWorker(home, paths);
  await ensureAgentLoaded(agent.id, {
    agentManager: second.manager,
    agentStorage: second.storage,
    logger,
  });
  await expect.poll(() => assistantText(second.manager.getTimeline(agent.id))).toBe("before");
  expect(second.manager.getAgent(agent.id)?.lifecycle).toBe("running");
  providers[0]!.complete();
  await expect.poll(() => second.manager.getAgent(agent.id)?.lifecycle).toBe("idle");
  expect(providers).toHaveLength(1);
  expect(second.local).toEqual([]);

  // The fenced first worker closing its stale view must not delete the record its successor uses.
  await first.manager.closeAgent(agent.id).catch(() => {});
  expect(await second.applied.read(agent.id)).not.toBeNull();
});

test("with the setting turned off, an agent whose session the host still runs is taken over", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");

  const first = startWorker(home, paths);
  const agent = await runningAgent(first, workdir);
  await settled(first, paths, agent.id);
  first.crash();

  const second = startWorker(home, paths, { enabled: false });
  await ensureAgentLoaded(agent.id, {
    agentManager: second.manager,
    agentStorage: second.storage,
    logger,
  });
  expect(second.local).toEqual([]);
  expect(providers).toHaveLength(1);
  expect(second.manager.getAgent(agent.id)?.lifecycle).toBe("running");
});

test("when the host dies mid-turn the agent continues from a queued continuation", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  const host = await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");

  const worker = startWorker(home, paths);
  worker.routing.reattach = { windowMs: 300, initialDelayMs: 20, maxDelayMs: 50 };
  const agent = await runningAgent(worker, workdir);
  await settled(worker, paths, agent.id);
  await host.close();

  await expect.poll(() => worker.continued, { timeout: 5_000 }).toEqual([agent.id]);
  // The fallback reopened the agent on a fresh session in the worker, since no host answers.
  await expect.poll(() => worker.local.length, { timeout: 5_000 }).toBe(1);
  expect(worker.manager.getAgent(agent.id)?.lifecycle).toBe("idle");
  expect(worker.manager.getTimeline(agent.id).some((item) => item.type === "error")).toBe(false);
  // Its record is gone with it, so the next startup does not report the agent lost again.
  expect(await worker.applied.read(agent.id)).toBeNull();
});

// Nov 14 incident: a host restart reopened every loaded thread and prompted idle ones, so dormant
// threads ran turns, one hit an exhausted account's usage limit and paused a worker team.
test("when the host dies, only interrupted turns and background work continue; idle agents wait", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  const host = await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");
  const worker = startWorker(home, paths);
  worker.routing.reattach = { windowMs: 300, initialDelayMs: 20, maxDelayMs: 50 };

  // A thread ended its turn with a background watcher meant to wake it.
  const watching = await runningAgent(worker, workdir);
  let asked = 0;
  providers[0]!.canStopRuntime = async () => {
    asked++;
    return false;
  };
  providers[0]!.complete();
  await expect.poll(() => asked, { timeout: 6_000 }).toBeGreaterThan(0);
  // A thread mid-turn.
  const busy = await runningAgent(worker, workdir);
  // A thread only loaded, whose provider answers it cannot stop, as Claude does before init.
  const loaded = await worker.manager.createAgent(
    { provider: "claude", cwd: workdir, model: "claude-haiku" },
    undefined,
    { workspaceId: undefined },
  );
  providers[2]!.canStopRuntime = async () => false;
  // A thread whose last check found nothing, then ran another turn that started a watcher; the
  // host dies before the check after that turn answers.
  const rewatched = await runningAgent(worker, workdir);
  let checked = 0;
  providers[3]!.canStopRuntime = async () => {
    checked++;
    return true;
  };
  providers[3]!.complete();
  await expect.poll(() => checked, { timeout: 6_000 }).toBeGreaterThan(0);
  const second = (async () => {
    for await (const _event of worker.manager.streamAgent(rewatched.id, "start a watcher")) {
      // Drained until the turn ends.
    }
  })();
  await expect.poll(() => worker.manager.getAgent(rewatched.id)?.lifecycle).toBe("running");
  providers[3]!.canStopRuntime = () => new Promise<boolean>(() => {});
  providers[3]!.complete();
  await second;
  for (const agent of [watching, busy, rewatched]) await settled(worker, paths, agent.id);
  await host.close();

  await expect
    .poll(() => worker.continued.toSorted(), { timeout: 5_000 })
    .toEqual([watching.id, busy.id, rewatched.id].toSorted());
  expect(worker.interrupted.get(watching.id)).toBe("background");
  expect(worker.interrupted.get(rewatched.id)).toBe("background");
  expect(worker.interrupted.get(busy.id)).toBe("turn");
  // The idle thread is closed and resumable: no provider started for it and no prompt queued.
  await expect.poll(() => worker.manager.getAgent(loaded.id), { timeout: 5_000 }).toBeNull();
  await expect.poll(() => worker.local.length, { timeout: 5_000 }).toBe(3);
  expect(await worker.applied.read(loaded.id)).toBeNull();

  // A prompt reopens it and the turn runs.
  await ensureAgentLoaded(loaded.id, {
    agentManager: worker.manager,
    agentStorage: worker.storage,
    logger,
  });
  const turn = (async () => {
    for await (const _event of worker.manager.streamAgent(loaded.id, "next task")) {
      // Drained until the turn ends.
    }
  })();
  await expect.poll(() => worker.local.length).toBe(4);
  worker.local[3]!.complete();
  await turn;
  expect(worker.local[3]!.calls).toEqual(["startTurn:next task"]);
  expect(worker.continued).not.toContain(loaded.id);
});

test("a host that is gone loses its session at once instead of waiting out the window", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  const host = await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");

  const worker = startWorker(home, paths);
  worker.routing.reattach = {
    windowMs: 60_000,
    aliveWindowMs: 120_000,
    initialDelayMs: 20,
    maxDelayMs: 50,
  };
  const agent = await runningAgent(worker, workdir);
  await settled(worker, paths, agent.id);
  // A closed host releases its lock: no process holds it, so nothing could still run the turn.
  await host.close();

  await expect.poll(() => worker.continued, { timeout: 3_000 }).toEqual([agent.id]);
  expect(providers).toHaveLength(1);
});

test("a session keeps reattaching past its window while the host process lives", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");

  const worker = startWorker(home, paths);
  worker.routing.reattach = {
    windowMs: 100,
    aliveWindowMs: 60_000,
    initialDelayMs: 20,
    maxDelayMs: 50,
  };
  const agent = await runningAgent(worker, workdir);
  const provider = providers[0]!;
  provider.text("before");
  await settled(worker, paths, agent.id);
  worker.setUnreachable(true);
  provider.text(" while unreachable");

  // Well past the reattach window, the host still runs, so the turn is not given up.
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(worker.continued).toEqual([]);
  expect(worker.local).toEqual([]);
  expect(worker.manager.getAgent(agent.id)?.lifecycle).toBe("running");

  worker.setUnreachable(false);
  await expect
    .poll(() => assistantText(worker.manager.getTimeline(agent.id)), { timeout: 5_000 })
    .toBe("before while unreachable");
  provider.complete();
  await expect.poll(() => worker.manager.getAgent(agent.id)?.lifecycle).toBe("idle");
  expect(worker.continued).toEqual([]);
  expect(providers).toHaveLength(1);
});

test("a permission answer to a live but silent host fails after the window and can be retried", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");

  const worker = startWorker(home, paths);
  worker.routing.reattach = {
    windowMs: 150,
    aliveWindowMs: 60_000,
    initialDelayMs: 20,
    maxDelayMs: 50,
  };
  const agent = await runningAgent(worker, workdir);
  const provider = providers[0]!;
  const answer = provider.requestPermission("perm-1");
  await expect
    .poll(() => [...(worker.manager.getAgent(agent.id)?.pendingPermissions.keys() ?? [])])
    .toEqual(["perm-1"]);
  await settled(worker, paths, agent.id);
  worker.setUnreachable(true);

  // The caller hears back within the window instead of waiting out the longer alive window, and
  // nothing reloads the session: the turn keeps running in the host.
  await expect(
    worker.manager.respondToPermission(agent.id, "perm-1", { behavior: "allow" }),
  ).rejects.toThrow(/not answering yet/);
  expect(worker.local).toEqual([]);
  expect(provider.closed).toBe(false);

  worker.setUnreachable(false);
  await expect
    .poll(
      () =>
        worker.manager
          .respondToPermission(agent.id, "perm-1", { behavior: "allow" })
          .then(() => true)
          .catch(() => false),
      { timeout: 5_000 },
    )
    .toBe(true);
  expect(await answer).toEqual({ behavior: "allow" });
  provider.complete();
  await expect.poll(() => worker.manager.getAgent(agent.id)?.lifecycle).toBe("idle");
  expect(worker.continued).toEqual([]);
  expect(providers).toHaveLength(1);
});

test("a host process that stays alive but silent is given up once the longer window ends", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");

  const worker = startWorker(home, paths);
  worker.routing.reattach = {
    windowMs: 100,
    aliveWindowMs: 400,
    initialDelayMs: 20,
    maxDelayMs: 50,
  };
  const agent = await runningAgent(worker, workdir);
  worker.setUnreachable(true);

  await expect.poll(() => worker.continued, { timeout: 5_000 }).toEqual([agent.id]);
});

test("a host that dies during a restart drain queues the continuation without reopening the agent", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  const host = await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");

  const worker = startWorker(home, paths);
  worker.routing.reattach = { windowMs: 300, initialDelayMs: 20, maxDelayMs: 50 };
  const agent = await runningAgent(worker, workdir);
  expect(worker.manager.beginRestartDrain("restart-1")).toBe(true);
  await host.close();

  await expect.poll(() => worker.continued, { timeout: 5_000 }).toEqual([agent.id]);
  // No session may open during the drain; the next worker loads the agent and continues it.
  expect(worker.local).toEqual([]);
  expect(worker.manager.getAgent(agent.id)?.lifecycle).not.toBe("error");
  expect(worker.manager.getTimeline(agent.id).some((item) => item.type === "error")).toBe(false);
});

test("a session that is reattaching when a restart begins is still treated as hosted", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");

  const first = startWorker(home, paths);
  const agent = await runningAgent(first, workdir);
  const provider = providers[0]!;
  provider.text("working");
  await settled(first, paths, agent.id);
  first.setUnreachable(true);
  provider.text(" while reattaching");

  // The provider runs outside this worker either way: no hold, no wrap-up steer, no interrupt.
  expect(first.manager.getRestartImpact().agents).toEqual([]);
  expect(first.manager.beginRestartDrain("restart-1")).toBe(true);
  expect(await first.manager.detachDurableSessions()).toBe(1);
  // A detached session stops reattaching, and reaching the host again neither closes the
  // provider nor takes the session from the next worker.
  first.setUnreachable(false);
  await first.manager.closeAgent(agent.id);
  expect(provider.closed).toBe(false);
  first.crash();

  const second = await restart(home, paths);
  await expect
    .poll(() => assistantText(second.manager.getTimeline(agent.id)))
    .toBe("working while reattaching");
  provider.complete();
  await expect.poll(() => second.manager.getAgent(agent.id)?.lifecycle).toBe("idle");
  expect(second.continued).toEqual([]);
  expect(providers).toHaveLength(1);
  expect([...first.local, ...second.local]).toEqual([]);
});

test("with the setting off, a session whose worker died before its first record is still taken over", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");

  const first = startWorker(home, paths);
  const agent = await runningAgent(first, workdir);
  await settled(first, paths, agent.id);
  first.crash();
  // As if the worker had died before its first acknowledgement.
  await first.applied.remove(agent.id);

  const second = startWorker(home, paths, { enabled: false });
  const plan = await planHostedStartup({ routing: second.routing, agents: second.storage, logger });
  expect(plan.adopted).toEqual([agent.id]);
  await loadAdoptedAgents({
    routing: second.routing,
    adopted: plan.adopted,
    loadAgent: (agentId) =>
      ensureAgentLoaded(agentId, {
        agentManager: second.manager,
        agentStorage: second.storage,
        logger,
      }),
    logger,
  });
  expect(second.manager.getAgent(agent.id)?.lifecycle).toBe("running");
  expect(second.local).toEqual([]);
  expect(providers).toHaveLength(1);
});

test("a host that is alive but not answering is waited for, never doubled by a local provider", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");

  const first = startWorker(home, paths);
  const agent = await runningAgent(first, workdir);
  await settled(first, paths, agent.id);
  first.crash();

  const second = startWorker(home, paths, { enabled: false });
  second.setUnreachable(true);
  // Startup does not wait, and does not call sessions of a living host lost.
  const plan = await planHostedStartup({ routing: second.routing, agents: second.storage, logger });
  expect(plan).toMatchObject({ adopted: [], lost: [], hostReachable: false });
  expect(await second.applied.read(agent.id)).not.toBeNull();

  // Loading waits for the host to answer and then takes the session over.
  const loading = ensureAgentLoaded(agent.id, {
    agentManager: second.manager,
    agentStorage: second.storage,
    logger,
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(second.local).toEqual([]);
  second.setUnreachable(false);
  await loading;
  expect(second.manager.getAgent(agent.id)?.lifecycle).toBe("running");
  expect(second.local).toEqual([]);
  expect(providers).toHaveLength(1);
});

test("a host that stays silent past the reattach window fails the load instead of doubling the provider", async () => {
  const home = scratch("hosted-restart-");
  const paths = sessionHostPaths(home);
  const providers: ControlledSession[] = [];
  await startHost(paths, providers);
  const workdir = scratch("hosted-restart-work-");

  const first = startWorker(home, paths);
  const agent = await runningAgent(first, workdir);
  await settled(first, paths, agent.id);
  first.crash();

  const second = startWorker(home, paths, { enabled: false });
  second.routing.reattach = { windowMs: 200, initialDelayMs: 20, maxDelayMs: 50 };
  second.setUnreachable(true);
  await expect(
    ensureAgentLoaded(agent.id, {
      agentManager: second.manager,
      agentStorage: second.storage,
      logger,
    }),
  ).rejects.toThrow(/not answering/);
  expect(second.local).toEqual([]);
  expect(providers).toHaveLength(1);
  expect(await second.applied.read(agent.id)).not.toBeNull();
});

const SOURCE = "source-account";
const TARGET = "target-account";

interface InterruptedSwitch {
  path: string;
  /** What the host runs for the thread when the next worker starts, and for which account. */
  hosted: { account: string; lastSeq: number } | null;
  /** An open for this account the host has accepted but not finished: neither listed nor attachable. */
  openingFor?: string;
  /** The in-flight open finishes before the thread loads; otherwise only after a first load. */
  opensBeforeLoad?: true;
  /** The owner the dead worker left behind, if any. */
  owner: string | null;
  /** The account the thread's saved record names. */
  recorded: string;
  /** What startup planning does with the thread's session, or false when it did not run. */
  startup: "closes" | "adopts" | "nothing" | false;
  /** The target opens and its close never reaches the host, as when registration fails. */
  strandTarget?: true;
  /**
   * The host opens the target, then the worker gets this instead of the reply: a dropped
   * connection, a reply it cannot read, or the host's own failure after installing the session.
   */
  lostReply?: "disconnected" | "invalid_frame" | "failed";
  /** The host stops answering this worker right after its first attach, while staying alive. */
  silentAfterAttach?: true;
  /** An adoption registered for this account, however it came to be. */
  adoptionFor?: string;
  /** Load by creating a session, as a switch does, instead of resuming the record. */
  create?: true;
  closeFails?: true;
  /** Durable sessions turned off since the session opened. */
  disabled?: true;
  /** The host is alive but does not answer this worker. */
  unreachable?: true;
  /** The account whose client loads the thread: the one its record names. */
  load: string;
  /** What the thread drives afterwards: a host session for an account, the worker, or a failure. */
  drives: string | "worker" | RegExp;
  opens: number;
  /** The recorded owner accounts once the thread has loaded. */
  ownerAfterLoad: string[] | null;
  /** The owner accounts recorded when the thread took over an existing session. */
  ownerAtTakeover?: string[];
}

interface FakeSession {
  account: string;
  lastSeq: number;
}

/** A session host that knows sessions by agent id only, as the real one does. */
function fakeSwitchHost(
  row: InterruptedSwitch,
  applied: AppliedSeqStore,
  agentId: string,
  hostId: string,
) {
  const state = {
    hosted: row.hosted ? { ...row.hosted } : (null as FakeSession | null),
    opening: row.openingFor ?? (null as string | null),
    closeFailures: row.closeFails ? Number.POSITIVE_INFINITY : 0,
    opens: 0,
    ownerAtOpen: [] as string[][],
    ownerAtTakeover: [] as string[][],
    closedFor: [] as string[],
    loseNextReply: null as string | null,
    unreachable: row.unreachable === true,
    goSilent: row.silentAfterAttach === true,
  };
  const finishOpening = () => {
    if (state.opening) state.hosted = { account: state.opening, lastSeq: 0 };
    state.opening = null;
    state.unreachable = false;
  };
  const snapshot = {
    id: "native-session",
    persistence: { provider: "codex", sessionId: "native-session" },
    activeTurnId: null,
    pendingPermissions: [],
    features: [],
  };
  function channelFor(session: FakeSession): HostedSession {
    return {
      sessionId: agentId,
      attach: { provider: "codex", lastSeq: session.lastSeq, snapshot },
      lastSeq: () => session.lastSeq,
      subscribe: () => () => {},
      onDetached: () => {},
      acknowledge: () => {},
      async call(request) {
        if (request.method !== "close") return null;
        if (state.closeFailures > 0) {
          state.closeFailures -= 1;
          throw new Error("The host did not answer the close");
        }
        if (state.hosted === session) state.hosted = null;
        state.closedFor.push(session.account);
        return null;
      },
      async history() {
        return { events: [], complete: true } as never;
      },
      release: () => {},
    };
  }
  // Like the real host, an open in flight is reserved but neither listed nor attachable.
  const host: SessionHostClient = {
    host: { id: hostId, pid: 1, startedAt: "2026-12-12T00:00:00Z" },
    mcpToken: "fixture-token",
    closed: false,
    async list() {
      return state.hosted
        ? [
            {
              sessionId: agentId,
              provider: "codex",
              lastSeq: state.hosted.lastSeq,
              attached: false,
              snapshot,
            },
          ]
        : [];
    },
    async attach(request) {
      if (state.goSilent) {
        state.goSilent = false;
        state.unreachable = true;
      }
      if (!state.hosted)
        throw new SessionHostClientError("not_found", "This session is not hosted.");
      // A replaying attach takes the session over; a null one only closes it.
      if (request.afterSeq !== null)
        state.ownerAtTakeover.push((await applied.readOwner(agentId))?.accounts ?? []);
      return channelFor(state.hosted);
    },
    async open(request) {
      if (state.hosted || state.opening)
        throw new SessionHostClientError("conflict", "This session is already hosted.");
      state.ownerAtOpen.push((await applied.readOwner(agentId))?.accounts ?? []);
      state.opens += 1;
      // Like the real host, the provider is built from the settings in the open request.
      const config = request.config as unknown as { customProvider?: { id: string } };
      state.hosted = { account: config.customProvider?.id ?? request.provider, lastSeq: 0 };
      const lost = state.loseNextReply;
      if (lost) {
        state.loseNextReply = null;
        state.opens -= 1;
        throw new SessionHostClientError(
          lost as "disconnected" | "invalid_frame" | "failed",
          "The open's reply did not arrive",
        );
      }
      return channelFor(state.hosted);
    },
    onClose: () => {},
    close: () => {},
  };
  const connector: SessionHostConnector = {
    connect: async () => (state.unreachable ? null : host),
    current: () => (state.unreachable ? null : host),
    present: async () => true,
    hostState: async () => "alive",
    knownMcpTokens: () => [],
    close: () => {},
  };
  return { connector, channelFor, finishOpening, state, snapshot };
}

/**
 * The target's open reaches the host but its reply does not reach the worker. Without the host's
 * own answer nothing may run in the worker and the claim stays; the host's refusal closes what it
 * installed, after which the worker may run the session.
 */
async function openTargetWithoutReply(
  lost: NonNullable<InterruptedSwitch["lostReply"]>,
  state: ReturnType<typeof fakeSwitchHost>["state"],
  open: () => Promise<AgentSession>,
): Promise<void> {
  state.loseNextReply = lost;
  if (lost !== "failed") {
    await expect(open()).rejects.toThrow(/may still be opening/);
    expect(state.hosted?.account).toBe(TARGET);
    return;
  }
  const local = await open();
  expect(local.isDurablyHosted?.()).not.toBe(true);
  expect(state.hosted).toBeNull();
  expect(state.closedFor).toEqual([TARGET]);
}

/** What the thread drives after loading, and that closing it ends that session and its owner. */
async function expectDriven(
  row: InterruptedSwitch,
  session: AgentSession,
  state: ReturnType<typeof fakeSwitchHost>["state"],
  applied: AppliedSeqStore,
  agentId: string,
): Promise<void> {
  expect(state.opens).toBe(row.opens);
  if (row.opens > 0) expect(state.ownerAtOpen.at(-1)).toContain(row.load);
  expect((await applied.readOwner(agentId))?.accounts ?? null).toEqual(row.ownerAfterLoad);
  if (row.ownerAtTakeover) expect(state.ownerAtTakeover.at(-1)).toEqual(row.ownerAtTakeover);
  state.closedFor.length = 0;
  if (row.drives === "worker") {
    expect(session.isDurablyHosted?.()).not.toBe(true);
    expect(state.hosted).toBeNull();
    return;
  }
  expect(session.isDurablyHosted?.()).toBe(true);
  expect(state.hosted?.account).toBe(row.drives);
  // Closing what the thread drives closes the session opened for its recorded account.
  await session.close();
  expect(state.closedFor).toEqual([row.drives]);
  expect(await applied.readOwner(agentId)).toBeNull();
}

/**
 * A thread switching from SOURCE to TARGET, interrupted at each point the session host can be
 * left holding a session its record does not name. Whatever happened, the thread must end up
 * driving a host session opened for the account it records, a worker session once the other
 * account's session is closed, or fail without driving anything.
 */
test.each<InterruptedSwitch>([
  {
    path: "the worker died after saving the owner, before the host opened the target",
    hosted: null,
    owner: TARGET,
    recorded: SOURCE,
    startup: "nothing",
    load: SOURCE,
    drives: SOURCE,
    opens: 1,
    ownerAfterLoad: [SOURCE],
  },
  {
    path: "the worker died after the target opened; the idle target is closed at startup",
    hosted: { account: TARGET, lastSeq: 0 },
    owner: TARGET,
    recorded: SOURCE,
    startup: "closes",
    load: SOURCE,
    drives: SOURCE,
    opens: 1,
    ownerAfterLoad: [SOURCE],
  },
  {
    path: "the worker died after the target recorded an event; startup closes it, not adopts it",
    hosted: { account: TARGET, lastSeq: 1 },
    owner: TARGET,
    recorded: SOURCE,
    startup: "closes",
    load: SOURCE,
    drives: SOURCE,
    opens: 1,
    ownerAfterLoad: [SOURCE],
  },
  {
    path: "the worker died while the host was opening the target, which finished after startup",
    hosted: null,
    openingFor: TARGET,
    opensBeforeLoad: true,
    owner: TARGET,
    recorded: SOURCE,
    startup: "nothing",
    load: SOURCE,
    drives: SOURCE,
    opens: 1,
    ownerAfterLoad: [SOURCE],
  },
  {
    path: "the target is still opening when the thread loads; the load waits it out, then closes it",
    hosted: null,
    openingFor: TARGET,
    owner: TARGET,
    recorded: SOURCE,
    startup: false,
    load: SOURCE,
    drives: SOURCE,
    opens: 1,
    ownerAfterLoad: [SOURCE],
  },
  {
    path: "startup did not decide the target; loading the thread closes it, not attaches it",
    hosted: { account: TARGET, lastSeq: 0 },
    owner: TARGET,
    recorded: SOURCE,
    startup: false,
    load: SOURCE,
    drives: SOURCE,
    opens: 1,
    ownerAfterLoad: [SOURCE],
  },
  {
    path: "registration failed and the target's close did not reach the host",
    hosted: null,
    owner: null,
    recorded: SOURCE,
    startup: false,
    strandTarget: true,
    load: SOURCE,
    drives: SOURCE,
    opens: 2,
    ownerAfterLoad: [SOURCE],
  },
  {
    path: "the host opened the target but its reply was lost; nothing ran in the worker",
    hosted: null,
    owner: null,
    recorded: SOURCE,
    startup: false,
    lostReply: "disconnected",
    load: SOURCE,
    drives: SOURCE,
    opens: 1,
    ownerAfterLoad: [SOURCE],
  },
  {
    path: "the host opened the target but its reply could not be read; nothing ran in the worker",
    hosted: null,
    owner: null,
    recorded: SOURCE,
    startup: false,
    lostReply: "invalid_frame",
    load: SOURCE,
    drives: SOURCE,
    opens: 1,
    ownerAfterLoad: [SOURCE],
  },
  {
    path: "the host refused the target after installing it; what it installed is closed first",
    hosted: null,
    owner: null,
    recorded: SOURCE,
    startup: false,
    lostReply: "failed",
    load: SOURCE,
    drives: SOURCE,
    opens: 1,
    ownerAfterLoad: [SOURCE],
  },
  {
    path: "a conflicting open's retry finds the host silent; the load fails, nothing runs locally",
    hosted: null,
    openingFor: TARGET,
    silentAfterAttach: true,
    owner: TARGET,
    recorded: SOURCE,
    startup: false,
    load: SOURCE,
    drives: SOURCE,
    opens: 1,
    ownerAfterLoad: [SOURCE],
  },
  {
    path: "a startup adoption registered for another account is closed when the thread loads",
    hosted: { account: TARGET, lastSeq: 1 },
    owner: null,
    recorded: SOURCE,
    startup: false,
    adoptionFor: TARGET,
    load: SOURCE,
    drives: SOURCE,
    opens: 1,
    ownerAfterLoad: [SOURCE],
  },
  {
    path: "with durable sessions off, an owner alone still closes the target before the worker runs",
    hosted: { account: TARGET, lastSeq: 0 },
    owner: TARGET,
    recorded: SOURCE,
    startup: false,
    disabled: true,
    load: SOURCE,
    drives: "worker",
    opens: 0,
    ownerAfterLoad: null,
  },
  {
    path: "with durable sessions off and the target still opening, one hosted open settles it",
    hosted: null,
    openingFor: TARGET,
    owner: TARGET,
    recorded: SOURCE,
    startup: false,
    disabled: true,
    load: SOURCE,
    drives: SOURCE,
    opens: 1,
    ownerAfterLoad: [SOURCE],
  },
  {
    path: "with durable sessions off, the settling open finds the host silent; the load fails",
    hosted: null,
    openingFor: TARGET,
    silentAfterAttach: true,
    owner: TARGET,
    recorded: SOURCE,
    startup: false,
    disabled: true,
    load: SOURCE,
    drives: "worker",
    opens: 0,
    ownerAfterLoad: null,
  },
  {
    path: "a host that does not answer, holding the target with an owner alone, fails the load",
    hosted: { account: TARGET, lastSeq: 0 },
    owner: TARGET,
    recorded: SOURCE,
    startup: false,
    unreachable: true,
    load: SOURCE,
    drives: /may still be opening/,
    opens: 0,
    ownerAfterLoad: [TARGET],
  },
  {
    path: "the other account's session cannot be closed; the load fails and nothing runs",
    hosted: { account: TARGET, lastSeq: 0 },
    owner: TARGET,
    recorded: SOURCE,
    startup: false,
    closeFails: true,
    load: SOURCE,
    drives: /did not answer/,
    opens: 0,
    ownerAfterLoad: [TARGET],
  },
  {
    path: "the switch committed; the target is adopted as before",
    hosted: { account: TARGET, lastSeq: 1 },
    owner: TARGET,
    recorded: TARGET,
    startup: "adopts",
    load: TARGET,
    drives: TARGET,
    opens: 0,
    ownerAfterLoad: [TARGET],
  },
  {
    path: "the source's close was skipped while reconnecting; the target opens over it",
    hosted: { account: SOURCE, lastSeq: 0 },
    owner: SOURCE,
    recorded: TARGET,
    startup: false,
    create: true,
    load: TARGET,
    drives: TARGET,
    opens: 1,
    ownerAfterLoad: [TARGET],
  },
  {
    path: "a session opened before owners were recorded is still adopted at startup",
    hosted: { account: SOURCE, lastSeq: 1 },
    owner: null,
    recorded: SOURCE,
    startup: "adopts",
    load: SOURCE,
    drives: SOURCE,
    opens: 0,
    ownerAfterLoad: null,
  },
  {
    path: "a session opened before owners were recorded is taken over on demand; its owner stays unknown",
    hosted: { account: SOURCE, lastSeq: 0 },
    owner: null,
    recorded: SOURCE,
    startup: false,
    load: SOURCE,
    drives: SOURCE,
    opens: 0,
    ownerAfterLoad: null,
    // Nothing is claimed before the takeover, so a crash there cannot record a false owner.
    ownerAtTakeover: [],
  },
])("an account switch cut short never drives another account's session: $path", async (row) => {
  const agentId = "switching-thread";
  const paths = sessionHostPaths(scratch("hosted-owner-"));
  const applied = createAppliedSeqStore(paths);
  const hostId = "fake-host";
  if (row.owner) await applied.addOwner(agentId, hostId, row.owner);

  const fake = fakeSwitchHost(row, applied, agentId, hostId);
  const { connector, channelFor, finishOpening, state, snapshot } = fake;
  const routing = {
    connector,
    logger,
    isEnabled: () => !row.disabled,
    reattach: { windowMs: 200, initialDelayMs: 10, maxDelayMs: 20 },
    adoptions: new Map<string, HostedAdoption>(),
    applied,
  };
  const worker = (account: string) =>
    createHostedAgentClient({
      inner: createTestAgentClient("codex"),
      routing,
      customProvider: { id: account, label: account, extends: "codex" },
    });
  const launch = { agentId };
  const config = { provider: "codex", cwd: "/scratch" };
  const load = () =>
    row.create
      ? worker(row.load).createSession(config, launch)
      : worker(row.load).resumeSession(snapshot.persistence, config, launch);

  if (row.strandTarget) {
    // The target opens, its registration fails, and closing it does not reach the host.
    const target = await worker(TARGET).createSession(config, launch);
    state.closeFailures = 1;
    await expect(target.close()).rejects.toThrow(/did not answer/);
    expect(state.hosted?.account).toBe(TARGET);
  }
  if (row.lostReply)
    await openTargetWithoutReply(row.lostReply, state, () =>
      worker(TARGET).createSession(config, launch),
    );
  if (row.adoptionFor && state.hosted) {
    routing.adoptions.set(agentId, {
      channel: channelFor(state.hosted),
      hostId,
      throughSeq: 0,
      lossy: false,
      account: row.adoptionFor,
    });
  }
  if (row.startup) {
    const plan = await planHostedStartup({
      routing,
      agents: { get: async () => ({ provider: row.recorded, cwd: "/scratch" }) },
      logger,
    });
    expect(plan.closed).toEqual(row.startup === "closes" ? [agentId] : []);
    expect(plan.adopted).toEqual(row.startup === "adopts" ? [agentId] : []);
  }
  if (row.opensBeforeLoad) finishOpening();
  if (state.opening) {
    // Neither taking over the in-flight open nor running the provider in the worker is safe.
    await expect(load()).rejects.toThrow(/may still be opening/);
    expect(state.opens).toBe(0);
    finishOpening();
  }

  if (row.drives instanceof RegExp) {
    await expect(load()).rejects.toThrow(row.drives);
    expect(state.hosted?.account).toBe(TARGET);
    expect(state.opens).toBe(0);
    expect((await applied.readOwner(agentId))?.accounts ?? null).toEqual(row.ownerAfterLoad);
    return;
  }
  await expectDriven(row, await load(), state, applied, agentId);
});

test("a native session busy refusal clears the hosted owner claim", async () => {
  const home = scratch("hosted-busy-");
  const paths = sessionHostPaths(home);
  const agentId = "busy-thread";
  const sessionId = "native-thread";
  const applied = createAppliedSeqStore(paths);
  const host = await startSessionHost({
    socketPath: paths.socketPath,
    token: await rotateSessionHostToken(paths),
    mcpToken: "fixture-token",
    async openSession() {
      expect((await applied.readOwner(agentId))?.accounts).toEqual(["codex"]);
      throw new NativeSessionBusyError({
        provider: "codex",
        sessionId,
        holder: { kind: "codex_cli" },
        canContinueInCopy: true,
      });
    },
  });
  cleanups.push(() => host.close());
  const { routing } = startWorker(home, paths);
  const worker = createHostedAgentClient({ inner: createTestAgentClient("codex"), routing });

  await expect(
    worker.resumeSession(
      { provider: "codex", sessionId },
      { provider: "codex", cwd: home },
      { agentId },
    ),
  ).rejects.toThrow(NativeSessionBusyError);
  expect(await applied.readOwner(agentId)).toBeNull();
});

test("a hosted Claude account records its registered provider id, not the base provider", async () => {
  const agentId = "derived-claude-thread";
  const applied = createAppliedSeqStore(sessionHostPaths(scratch("hosted-owner-")));
  const row: InterruptedSwitch = {
    path: "registry",
    hosted: null,
    owner: null,
    recorded: "claude-two",
    startup: false,
    load: "claude-two",
    drives: "claude-two",
    opens: 1,
    ownerAfterLoad: ["claude-two"],
  };
  const { connector, state } = fakeSwitchHost(row, applied, agentId, "fake-host");
  const registry = buildProviderRegistry(logger, {
    providerOverrides: { "claude-two": { extends: "claude", label: "Claude two" } },
    sessionHost: { connector, logger, isEnabled: () => true, applied },
  });
  await registry["claude-two"]!.createClient(logger).createSession(
    { provider: "claude-two", cwd: "/scratch" },
    { agentId },
  );
  expect(state.ownerAtOpen).toEqual([["claude-two"]]);
});
