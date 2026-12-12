import type { HeavyJob, HeavyJobStatus } from "@getpaseo/protocol/heavy-jobs";
import { describe, expect, it } from "vitest";
import {
  deriveBuildQueueView,
  findBuildQueueThreadOwner,
  type BuildQueueEnvironmentInput,
} from "./model";

const NOW = Date.parse("2026-12-07T22:00:05Z");
const at = (hms: string) => Date.parse(`2026-12-07T${hms}Z`);
const titles: Record<string, string> = {
  gate: "release checks",
  quota: "quota switch",
  codex: "codex resume blocked",
};
const threadOwner = (agentId: string) =>
  titles[agentId] ? { serverId: "host", title: titles[agentId] } : null;

function job(id: string, overrides: Partial<HeavyJob>): HeavyJob {
  return { id, label: id, state: "waiting", ...overrides };
}

// What scripts/heavy-job.mjs writes while one job holds the slot and three wait in grant order.
const slotLine: HeavyJobStatus = {
  version: 1,
  kind: "slot",
  observedAt: NOW - 2_000,
  jobs: [
    job("server-build", { state: "running", agentId: "gate", startedAt: at("21:44:12") }),
    job("typecheck", { agentId: "quota", arrivedAt: at("21:43:20"), wait: { reason: "slot" } }),
    job("app-tests", { agentId: "codex", arrivedAt: at("21:44:16"), wait: { reason: "slot" } }),
    job("held-by-unknown", {
      agentId: "someone-unknown",
      arrivedAt: at("21:50:00"),
      wait: { reason: "slot" },
    }),
    job("no-thread", { arrivedAt: at("21:53:59"), wait: { reason: "slot" } }),
  ],
};

const options = { now: NOW, viewerServerId: "host", viewerAgentId: "codex", threadOwner };

describe("deriveBuildQueueView", () => {
  it("shows who runs, who waits in line order, whom each waits behind and why", () => {
    const view = deriveBuildQueueView(
      [{ serverId: "host", label: "Host", status: slotLine }],
      options,
    );
    expect([view.runningCount, view.waitingCount, view.visible]).toEqual([1, 4, true]);
    const [host] = view.environments;
    expect(host.running.map((row) => [row.id, row.thread?.title])).toEqual([
      ["server-build", "release checks"],
    ]);
    // The first waits for the running job; everyone after it waits behind the first.
    expect(
      host.waiting.map((row) => [row.id, row.position, row.wait?.kind, row.wait?.behindId]),
    ).toEqual([
      ["typecheck", 1, "slot", "server-build"],
      ["app-tests", 2, "behind", "typecheck"],
      ["held-by-unknown", 3, "behind", "typecheck"],
      ["no-thread", 4, "behind", "typecheck"],
    ]);
    // The viewer's own job is marked, and a job's thread falls back to no title when unknown.
    expect(host.waiting.filter((row) => row.mine).map((row) => row.id)).toEqual(["app-tests"]);
    expect(host.waiting[2].thread).toBeNull();
    expect(host.waiting[3].thread).toBeNull();
    // What the line holds up: four waiting jobs from three threads (one job has no thread).
    expect(host.heldThreads).toBe(3);
    // A one-at-a-time queue writes only on changes, so its age alone is not staleness.
    expect(host.stale).toBe(false);
  });

  it("says when the memory guard holds the first job back", () => {
    const held: HeavyJobStatus = {
      ...slotLine,
      jobs: [
        job("typecheck", { wait: { reason: "memory", text: "only 8% of memory is free" } }),
        job("web-build", { wait: { reason: "slot" } }),
      ],
    };
    const [env] = deriveBuildQueueView([{ serverId: "dev", label: "Dev", status: held }], {
      ...options,
      viewerAgentId: null,
    }).environments;
    expect(env.waiting.map((row) => row.wait?.kind)).toEqual(["memory", "behind"]);
  });

  it("marks a computer stale when its last read failed, as of its last good read", () => {
    const read = (input: Partial<BuildQueueEnvironmentInput>) => {
      const [env] = deriveBuildQueueView(
        [{ serverId: "dev", label: "Dev", status: slotLine, ...input }],
        options,
      ).environments;
      return [env.stale, env.asOf];
    };
    expect(read({})).toEqual([false, null]);
    expect(read({ fetchFailed: true, readAt: NOW - 30_000 })).toEqual([true, NOW - 30_000]);
    // A time no clock can show, here nanoseconds, is never shown.
    const garbled = { ...slotLine, observedAt: NOW * 1_000_000 };
    expect(read({ status: garbled, fetchFailed: true })).toEqual([true, null]);
    // A refused file has no line, so nothing to date.
    expect(
      read({ status: null, error: "The status file is too large.", fetchFailed: true }),
    ).toEqual([true, null]);
  });

  it("shows a refused status file as that computer's error, and hides the card when nothing runs", () => {
    const idle: HeavyJobStatus = { version: 1, kind: "slot", observedAt: NOW, jobs: [] };
    const refused = deriveBuildQueueView(
      [
        { serverId: "host", label: "Host", status: null, error: "The status file is too large." },
        { serverId: "dev", label: "Dev", status: idle },
        { serverId: "laptop", label: "Laptop", status: null },
      ],
      options,
    );
    expect(refused.visible).toBe(true);
    // A computer without a status file is left out entirely.
    expect(refused.environments.map((env) => [env.label, env.error])).toEqual([
      ["Host", "The status file is too large."],
      ["Dev", null],
    ]);
    const quiet = deriveBuildQueueView([{ serverId: "dev", label: "Dev", status: idle }], options);
    expect(quiet.visible).toBe(false);
  });

  it("shows a shared queue once and links jobs to the daemon that owns each thread", () => {
    const shared = { ...slotLine, queueId: "a".repeat(64) };
    const directory = {
      serverIds: ["peer", "host"],
      read: (serverId: string, agentId: string) => {
        if (serverId === "host" && titles[agentId]) return { title: titles[agentId] };
        if (serverId === "peer" && agentId === "quota") return { title: "Ambiguous thread" };
        if (serverId === "peer" && agentId === "someone-unknown") return { title: "Peer thread" };
        return null;
      },
    };
    const view = deriveBuildQueueView(
      [
        { serverId: "peer", label: "Peer", status: shared },
        { serverId: "host", label: "Host", status: shared },
      ],
      {
        ...options,
        threadOwner: (id) => findBuildQueueThreadOwner(id, directory),
      },
    );
    expect(view.environments.map((entry) => entry.serverId)).toEqual(["peer"]);
    expect([view.runningCount, view.waitingCount]).toEqual([1, 4]);
    expect(view.environments[0].running[0].thread).toMatchObject({
      serverId: "host",
      agentId: "gate",
    });
    expect(view.environments[0].waiting[0]).toMatchObject({ thread: null, hasThread: true });
    expect(view.environments[0].waiting[3]).toMatchObject({ thread: null, hasThread: false });
    expect(view.environments[0].waiting[1].mine).toBe(true);
    expect(view.environments[0].waiting[2].thread).toMatchObject({
      serverId: "peer",
      agentId: "someone-unknown",
    });
  });

  it("measures time by the computer's own clock, not the viewing device's", () => {
    // The phone's clock runs five minutes ahead of the computer that wrote the line.
    const [host] = deriveBuildQueueView(
      [{ serverId: "host", label: "Host", status: slotLine, hostNow: NOW }],
      { ...options, now: NOW + 300_000 },
    ).environments;
    expect(host.now).toBe(NOW);
  });
});
