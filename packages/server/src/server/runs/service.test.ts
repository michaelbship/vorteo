import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import { stepLabels } from "./daemon/labels.js";
import type { StepToStart } from "./engine/driver.js";
import type { DoerPort } from "./ports/router.js";
import {
  createRunService,
  type RunProblem,
  type RunReport,
  type RunService,
  type StepThread,
} from "./service.js";

const DRAFT = {
  format: 1,
  id: "small-change",
  name: "Small change",
  spendingLimitTokens: null,
  items: [
    { kind: "step", name: "Build", doer: { by: "agent-profile", profile: "builder" } },
    {
      kind: "step",
      name: "Tests",
      doer: { by: "command", command: { kind: "check", text: "npm test" } },
    },
  ],
};

interface Daemon {
  service: RunService;
  report: RunReport;
  starts: StepToStart[];
  checks: string[];
  problems: RunProblem[];
  closed: number;
}

let home: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "paseo-run-service-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

/** A daemon's life: the same home, a new process. */
function boot(): Daemon {
  const daemon = { starts: [], checks: [], problems: [], closed: 0 } as unknown as Daemon;
  const doer = (link: (start: StepToStart) => ReturnType<DoerPort["start"]>): DoerPort => ({
    start(start) {
      daemon.starts.push(start);
      return link(start);
    },
    async stop() {},
    async check({ step }) {
      daemon.checks.push(step.name);
    },
  });
  daemon.service = createRunService({
    home,
    now: () => new Date("2026-01-02T03:04:05.000Z"),
    actions: new Set(),
    onProblem: (problem) => daemon.problems.push(problem),
    outside(report) {
      daemon.report = report;
      return {
        doers: {
          agent: doer((start) => ({ kind: "thread", agentId: `thread-${start.step.name}` })),
          check: doer(() => ({ kind: "command" })),
          you: doer(() => ({ kind: "question", questionId: "question" })),
        },
        questions: { async askYou() {}, async runEnded() {} },
        async close() {
          daemon.closed += 1;
        },
      };
    },
  });
  return daemon;
}

function threadOf(start: StepToStart): StepThread {
  return {
    agentId: `thread-${start.step.name}`,
    labels: stepLabels(start.run.runId, start.ticket),
  };
}

async function started(daemon: Daemon, name: string): Promise<StepToStart> {
  await expect.poll(() => daemon.starts.map((start) => start.step.name)).toContain(name);
  return daemon.starts.findLast((start) => start.step.name === name)!;
}

const STARTER: StepThread = { agentId: "starter", labels: {} };
const START = {
  callerAgentId: STARTER.agentId,
  graphId: "small-change",
  request: "Fix the login page",
  runKey: "first",
  directory: "/work",
};
const DONE = { outcome: "done", summary: "Built it.", values: {}, commit: null };

it("runs a saved graph from a thread's call to its end, and across a daemon restart", async () => {
  const first = boot();
  expect((await first.service.saveGraph(DRAFT)).kind).toBe("saved");

  const verdict = await first.service.startRun(START);
  if (verdict.kind !== "started") throw new Error(verdict.kind);
  const { runId } = verdict;
  // A repeated call names the same run and starts nothing new.
  expect(await first.service.startRun(START)).toEqual({ kind: "already", runId });

  const build = await started(first, "Build");
  expect((await first.service.viewRun(runId, STARTER))?.atWork).toMatchObject([
    { step: "Build", link: { kind: "thread", agentId: "thread-Build" } },
  ]);
  // Another run's thread, and a thread posing as the step's, get nowhere.
  expect(await first.service.viewRun(runId, { agentId: "stranger", labels: {} })).toBeNull();
  const poser = { ...threadOf(build), agentId: "thread-Poser" };
  expect((await first.service.finishStep(poser, DONE)).kind).toBe("refused");
  expect((await first.service.stopRun(runId, "stranger")).kind).toBe("refused");

  expect(await first.service.finishStep(threadOf(build), DONE)).toEqual({ kind: "accepted" });
  expect(await first.service.finishStep(threadOf(build), DONE)).toEqual({
    kind: "already",
    outcome: "done",
  });
  const tests = await started(first, "Tests");
  await first.service.close();
  expect(first.closed).toBe(1);
  expect((await first.service.finishStep(threadOf(build), DONE)).kind).toBe("refused");

  // The daemon comes back: the check that was running is looked at, and nothing starts twice.
  const second = boot();
  await second.service.recover();
  expect(second.checks).toEqual(["Tests"]);
  expect(second.starts).toEqual([]);

  await second.report.finish(runId, {
    ticket: tests.ticket,
    outcome: "passed",
    result: { summary: "", values: {}, commit: null, attachments: ["output.log"] },
  });
  await expect.poll(async () => (await second.service.viewRun(runId, STARTER))?.ended).toBe("Done");
  expect([...first.problems, ...second.problems]).toEqual([]);
});

it("refuses to start a graph with a step nothing here can do yet", async () => {
  const { service } = boot();
  await service.saveGraph({
    ...DRAFT,
    id: "with-merge",
    items: [
      ...DRAFT.items,
      { kind: "step", name: "Carry over", doer: { by: "existing-thread", thread: "builds" } },
    ],
  });
  const verdict = await service.startRun({ ...START, graphId: "with-merge" });
  expect(verdict).toMatchObject({ kind: "refused" });
  expect(JSON.stringify(verdict)).toContain("Carry over");
  expect(await service.startRun({ ...START, graphId: "missing" })).toMatchObject({
    kind: "refused",
  });
});
