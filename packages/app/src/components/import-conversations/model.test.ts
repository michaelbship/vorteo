import { describe, expect, it } from "vitest";
import type {
  ImportConversationEntry,
  ImportConversationResultItem,
} from "@getpaseo/client/internal/daemon-client";
import {
  getSessionKey,
  groupEntriesByProject,
  planSelection,
  resolveChosenEntries,
  retrySelection,
  summarizeRun,
  toggleGroupPicked,
  toSelection,
} from "./model";
import { flowReducer, initialFlowState, type FlowState } from "./flow";

const NOW = Date.parse("2026-12-07T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function entry(
  id: string,
  ageDays: number,
  status: string,
  project: { id: string | null; name: string },
): ImportConversationEntry {
  return {
    providerId: "claude",
    providerLabel: "Claude",
    programId: "claude",
    programLabel: "Claude",
    providerHandleId: id,
    cwd: `/work/${project.name}`,
    title: `Conversation ${id}`,
    lastActivityAt: new Date(NOW - ageDays * DAY).toISOString(),
    status,
    placement: {
      projectId: project.id,
      projectName: project.name,
      placement: project.id ? "existing_workspace" : "new_project",
    },
  };
}

function item(
  id: string,
  outcome: string,
  extra: Partial<ImportConversationResultItem> = {},
): ImportConversationResultItem {
  return {
    providerId: "claude",
    providerHandleId: id,
    programId: "claude",
    title: `Conversation ${id}`,
    outcome,
    placement: {
      projectId: "prj_billing",
      projectName: "billing-service",
      placement: "existing_workspace",
    },
    ...extra,
  };
}

const billing = { id: "prj_billing", name: "billing-service" };
const cli = { id: null, name: "cli-prototype" };

describe("bring in conversations: what is sent", () => {
  it("never chooses a conversation the Host said it would leave out", () => {
    const entries = [
      entry("a", 2, "available", billing),
      entry("b", 40, "available", billing),
      entry("c", 3, "in_vorteo", billing),
      entry("e", 0, "in_use", billing),
      entry("f", 4, "available", cli),
    ];
    const sent = (mode: "recent" | "all" | "pick", picked: ReadonlySet<string> = new Set()) =>
      toSelection(resolveChosenEntries({ entries, mode, pickedKeys: picked, now: NOW }))
        .map((selection) => selection.providerHandleId)
        .sort();
    expect(sent("recent")).toEqual(["a", "f"]);
    expect(sent("all")).toEqual(["a", "b", "f"]);
    expect(sent("pick", toggleGroupPicked(groupEntriesByProject(entries)[0]!, new Set()))).toEqual([
      "a",
      "b",
    ]);
  });

  it("starts exactly the plan the check showed, without new projects left out", () => {
    const dryRun = {
      items: [
        item("a", "will_import"),
        item("live", "skipped", { reason: "in_use" }),
        item("c", "will_import", {
          placement: { projectId: null, projectName: "cli-prototype", placement: "new_project" },
        }),
      ],
    };
    const handles = (leaveOut: boolean) =>
      planSelection(dryRun, leaveOut).map((selection) => selection.providerHandleId);
    expect(handles(false)).toEqual(["a", "c"]);
    expect(handles(true)).toEqual(["a"]);
  });
});

describe("bring in conversations: a run", () => {
  const started = (state: FlowState = initialFlowState, attempt = 1) =>
    flowReducer(state, { type: "runStarted", attempt, total: 3, newProjects: "create" });

  it("ignores answers for an earlier attempt and a second press while running", () => {
    let state = started();
    expect(
      flowReducer(state, { type: "runStarted", attempt: 2, total: 1, newProjects: "create" }),
    ).toBe(state);
    state = flowReducer(state, {
      type: "runFinished",
      attempt: 1,
      items: [item("a", "failed", { reason: "import_failed" })],
    });
    state = started(state, 2);
    const late = flowReducer(state, {
      type: "runItems",
      attempt: 1,
      items: [item("a", "imported", { verified: true, agentId: "x" })],
      done: 1,
    });
    expect(late).toBe(state);
  });

  it("keeps what the Host reported when the connection drops, and marks only the rest unknown", () => {
    let state = started();
    state = flowReducer(state, {
      type: "runItems",
      attempt: 1,
      done: 2,
      items: [
        item("a", "imported", { verified: true, agentId: "agent-a" }),
        item("b", "failed", { reason: "not_verified", verified: false, agentId: "agent-b" }),
      ],
    });
    state = flowReducer(state, {
      type: "runLost",
      attempt: 1,
      message: "Connection lost",
      sent: ["a", "b", "c"].map((id) => ({
        providerId: "claude",
        providerHandleId: id,
        programId: "claude",
        title: id,
      })),
    });
    const results = state.run!.results;
    expect(results.get("claude:a")).toMatchObject({ outcome: "imported", agentId: "agent-a" });
    expect(results.get("claude:b")).toMatchObject({ reason: "not_verified", agentId: "agent-b" });
    expect(results.get("claude:c")).toMatchObject({ outcome: "failed", reason: "connection_lost" });
    // Try again resends only what has no thread.
    expect(retrySelection(results).map(getSessionKey)).toEqual(["claude:c"]);

    // The retry finds c already in Vorteo: the Host brought it in while the connection was down.
    state = started(state, 2);
    state = flowReducer(state, {
      type: "runFinished",
      attempt: 2,
      items: [item("c", "skipped", { reason: "in_vorteo", agentId: "agent-c" })],
    });
    const summary = summarizeRun(state.run!.results, state.run!.lostBefore, new Map());
    expect(summary.verified).toBe(1);
    expect(summary.unconfirmed.map((unconfirmed) => unconfirmed.key)).toEqual([
      "claude:b",
      "claude:c",
    ]);
    expect(summary.failures).toEqual([]);
    expect(summary.changed).toBe(0);
  });

  it("names why each conversation stayed out", () => {
    const results = new Map(
      [
        item("a", "imported", { verified: true, agentId: "agent-a" }),
        item("gone", "skipped", { reason: "not_found" }),
        item("live", "skipped", { reason: "in_use" }),
        item("f", "failed", { reason: "import_failed", message: "Provider refused" }),
      ].map((result) => [getSessionKey(result), result]),
    );
    const summary = summarizeRun(
      results,
      new Set(),
      new Map([["claude:a", "/work/billing-service"]]),
    );
    expect(summary).toMatchObject({ verified: 1, changed: 1, missing: 1 });
    expect(summary.failures.map((failure) => failure.key)).toEqual(["claude:f"]);
    expect(summary.projects).toEqual([
      expect.objectContaining({ name: "billing-service", count: 1, agentId: "agent-a" }),
    ]);
  });
});
