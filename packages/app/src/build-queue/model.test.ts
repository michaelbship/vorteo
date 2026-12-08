import type { HeavyJob, HeavyJobStatus } from "@getpaseo/protocol/heavy-jobs";
import { describe, expect, it } from "vitest";
import { IDENTITY_COLOR_NAMES, deriveIdentityColorName } from "@/styles/identity-colors";
import { deriveBuildQueueView, type BuildQueueEnvironmentInput } from "./model";

const NOW = Date.parse("2026-12-07T22:00:05Z");
const at = (hms: string) => Date.parse(`2026-12-07T${hms}Z`);
const titles: Record<string, string> = {
  gate: "heavy-work gate",
  quota: "quota switch",
  codex: "codex resume blocked",
};
const threadTitle = (agentId: string) => titles[agentId] ?? null;

function job(id: string, overrides: Partial<HeavyJob>): HeavyJob {
  return { id, label: id, state: "waiting", ...overrides };
}

// The shape of this Mac's real line at 2:00 pm on 7 December: two jobs running, the first in
// line waiting for three cores of room under the 80% target, the rest behind it.
const budgetLine: HeavyJobStatus = {
  version: 1,
  kind: "budget",
  observedAt: NOW - 2_000,
  budget: {
    cores: 10,
    targetPercent: 80,
    usedPercent: 67,
    roomCores: 1.3,
    measuredAt: NOW - 3_000,
  },
  hold: null,
  jobs: [
    job("bench", {
      state: "running",
      agentId: "gate",
      cores: 3,
      arrivedAt: at("21:31:43"),
      startedAt: at("21:44:12"),
    }),
    job("trial", { state: "running", agentId: "gate", cores: 2, startedAt: at("21:51:58") }),
    job("quota-commit", {
      agentId: "quota",
      cores: 3,
      arrivedAt: at("21:43:20"),
      wait: { reason: "processor", text: "First in line." },
    }),
    job("codex-e2e", {
      agentId: "codex",
      cores: 3,
      arrivedAt: at("21:44:16"),
      wait: { reason: "processor", text: 'Behind "quota-commit".', behind: "quota-commit" },
    }),
    job("held-by-line", {
      agentId: "someone-unknown",
      cores: 1,
      arrivedAt: at("21:50:00"),
      wait: { reason: "queue", text: "Held by the line." },
    }),
    job("no-thread", { cores: 3, arrivedAt: at("21:53:59"), wait: { reason: "processor" } }),
  ],
};

describe("deriveBuildQueueView", () => {
  it("shows who runs, who waits in line order, who each waits behind and why", () => {
    const view = deriveBuildQueueView([{ serverId: "host", label: "Host", status: budgetLine }], {
      now: NOW,
      viewerAgentId: "codex",
      threadTitle,
    });
    expect(view.runningCount).toBe(2);
    expect(view.waitingCount).toBe(4);
    const [host] = view.environments;

    expect(host.running.map((row) => [row.id, row.thread?.title, row.cores])).toEqual([
      ["bench", "heavy-work gate", 3],
      ["trial", "heavy-work gate", 2],
    ]);
    expect(host.waiting.map((row) => [row.id, row.position, row.wait?.kind])).toEqual([
      ["quota-commit", 1, "room"],
      ["codex-e2e", 2, "behind"],
      ["held-by-line", 3, "line"],
      ["no-thread", 4, "behind"],
    ]);
    // The first in line waits for room for the 3 cores it needs.
    expect(host.waiting[0].wait?.needCores).toBe(3);
    // The viewer's own job is marked, and a job's thread falls back to no title when unknown.
    expect(host.waiting.filter((row) => row.mine).map((row) => row.id)).toEqual(["codex-e2e"]);
    expect(host.waiting[2].thread).toMatchObject({ agentId: "someone-unknown", title: null });
    expect(host.waiting[3].thread).toBeNull();
    // What the line holds up: four waiting jobs from three threads (one job has no thread).
    expect(host.heldThreads).toBe(3);
    expect(view.visible).toBe(true);

    // Capacity: granted cores per running job, and the rest of the measured use as other load.
    expect(host.capacity).toMatchObject({ cores: 10, targetPercent: 80, usedPercent: 67 });
    expect(host.capacity?.segments.map((segment) => [segment.jobId, segment.cores])).toEqual([
      ["bench", 3],
      ["trial", 2],
    ]);
    expect(host.capacity?.otherCores).toBeCloseTo(1.7);
    expect(host.stale).toBe(false);
  });

  it("puts the first waiter of a one-at-a-time queue behind the running job", () => {
    const slot: HeavyJobStatus = {
      version: 1,
      kind: "slot",
      observedAt: NOW,
      jobs: [
        job("server build", { state: "running", startedAt: NOW - 60_000 }),
        job("typecheck", { wait: { reason: "slot" } }),
        job("web build", { wait: { reason: "slot" } }),
      ],
    };
    const [env] = deriveBuildQueueView([{ serverId: "dev", label: "Dev", status: slot }], {
      now: NOW,
      viewerAgentId: null,
      threadTitle,
    }).environments;
    expect(env.capacity).toBeNull();
    expect(env.waiting.map((row) => [row.id, row.wait?.kind, row.wait?.behindId])).toEqual([
      ["typecheck", "slot", "server build"],
      ["web build", "behind", "typecheck"],
    ]);
  });

  it("explains a hold on all new work and leaves out environments without a line", () => {
    const quiet: HeavyJobStatus = {
      ...budgetLine,
      observedAt: NOW - 120_000,
      hold: { reason: "quiet", text: "Vorteo restarted 40s ago.", until: NOW + 80_000 },
      jobs: [
        job("quota-commit", {
          agentId: "quota",
          arrivedAt: at("21:43:20"),
          wait: { reason: "quiet" },
        }),
        job("codex-e2e", {
          agentId: "codex",
          arrivedAt: at("21:44:16"),
          wait: { reason: "quiet" },
        }),
      ],
    };
    const view = deriveBuildQueueView(
      [
        { serverId: "host", label: "Host", status: quiet },
        { serverId: "dev", label: "Dev", status: null },
      ],
      { now: NOW, viewerAgentId: null, threadTitle },
    );
    expect(view.environments.map((env) => env.label)).toEqual(["Host"]);
    const [host] = view.environments;
    expect(host.hold).toMatchObject({ kind: "restart", until: NOW + 80_000 });
    expect(new Set(host.waiting.map((row) => row.wait?.kind))).toEqual(new Set(["restart"]));
    // A busy line written two minutes ago is shown with its time, not as current.
    expect(host.stale).toBe(true);
  });

  it("draws no capacity bar without cores, and no hold time a clock cannot show", () => {
    const odd: HeavyJobStatus = {
      ...budgetLine,
      budget: { cores: 0, targetPercent: 80, usedPercent: 50 },
      hold: { reason: "quiet", until: NOW * 1_000_000 },
    };
    const [host] = deriveBuildQueueView([{ serverId: "host", label: "Host", status: odd }], {
      now: NOW,
      viewerAgentId: null,
      threadTitle,
    }).environments;
    expect(host.capacity).toBeNull();
    expect(host.hold).toMatchObject({ kind: "restart", until: null });
  });

  it("marks a computer stale when its last read failed, as of its last good read", () => {
    const slot: HeavyJobStatus = {
      version: 1,
      kind: "slot",
      observedAt: NOW - 600_000,
      jobs: [job("server build", { state: "running", startedAt: NOW - 600_000 })],
    };
    const read = (input: Partial<BuildQueueEnvironmentInput>) => {
      const [env] = deriveBuildQueueView(
        [{ serverId: "dev", label: "Dev", status: slot, ...input }],
        { now: NOW, viewerAgentId: null, threadTitle },
      ).environments;
      return [env.stale, env.asOf];
    };
    // A one-at-a-time queue writes only when something changes, so its age alone means nothing.
    expect(read({})).toEqual([false, null]);
    expect(read({ fetchFailed: true, readAt: NOW - 30_000 })).toEqual([true, NOW - 30_000]);
    // A time no clock can show, here nanoseconds, is never shown.
    const garbled = { ...slot, observedAt: NOW * 1_000_000 };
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
      ],
      { now: NOW, viewerAgentId: null, threadTitle },
    );
    expect(refused.visible).toBe(true);
    expect(refused.environments.map((env) => [env.label, env.error])).toEqual([
      ["Host", "The status file is too large."],
      ["Dev", null],
    ]);
    const quiet = deriveBuildQueueView([{ serverId: "dev", label: "Dev", status: idle }], {
      now: NOW,
      viewerAgentId: null,
      threadTitle,
    });
    expect(quiet.visible).toBe(false);
  });

  it("never gives two threads colours of nearly the same hue while others are free", () => {
    const idWith = (name: string) => {
      for (let n = 0; ; n += 1)
        if (deriveIdentityColorName(`thread-${n}`) === name) return `thread-${n}`;
    };
    // Each first colour, and the colours that read as the same beside it.
    for (const [first, second, near] of [
      ["sky", "blue", ["teal", "sky", "blue"]],
      ["red", "orange", ["pink", "red", "orange"]],
    ] as const) {
      const pair: HeavyJobStatus = {
        version: 1,
        kind: "slot",
        observedAt: NOW,
        jobs: [
          job("first", { state: "running", agentId: idWith(first), startedAt: NOW - 60_000 }),
          job("second", { agentId: idWith(second), arrivedAt: NOW - 30_000 }),
        ],
      };
      const [env] = deriveBuildQueueView([{ serverId: "host", label: "Host", status: pair }], {
        now: NOW,
        viewerAgentId: null,
        threadTitle,
      }).environments;
      const names = [...env.running, ...env.waiting].map(
        (row) => IDENTITY_COLOR_NAMES[row.thread?.colorIndex ?? 0],
      );
      expect(names[0]).toBe(first);
      expect(near).not.toContain(names[1]);
    }
    const twins: HeavyJobStatus = {
      version: 1,
      kind: "slot",
      observedAt: NOW,
      jobs: [
        job("first", { state: "running", agentId: idWith("sky"), startedAt: NOW - 60_000 }),
        job("second", { agentId: idWith("blue"), arrivedAt: NOW - 30_000 }),
      ],
    };
    const [env] = deriveBuildQueueView([{ serverId: "host", label: "Host", status: twins }], {
      now: NOW,
      viewerAgentId: null,
      threadTitle,
    }).environments;
    const names = [...env.running, ...env.waiting].map(
      (row) => IDENTITY_COLOR_NAMES[row.thread?.colorIndex ?? 0],
    );
    expect(names[0]).toBe("sky");
    expect(["sky", "blue"]).not.toContain(names[1]);
  });

  it("measures age by the computer's own clock, not the viewing device's", () => {
    // The phone's clock runs five minutes ahead of the computer that wrote the line.
    const [host] = deriveBuildQueueView(
      [{ serverId: "host", label: "Host", status: budgetLine, hostNow: NOW }],
      { now: NOW + 300_000, viewerAgentId: null, threadTitle },
    ).environments;
    expect(host.now).toBe(NOW);
    expect(host.stale).toBe(false);
  });
});
