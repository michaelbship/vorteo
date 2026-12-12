import { describe, expect, it } from "vitest";
import { factoryLeanReprioritize } from "@getpaseo/server/factory-lean";
import { scoutCharter } from "./charters/scout.js";
import { leanConversationCharter } from "./conversation.js";
import { createLeanHandlers } from "./handlers.js";
import { deriveStages, type IssueLedger } from "./issue-state.js";
import { runnerTitle } from "./runner-workspaces.js";
import { emptyLedger } from "./state.js";
import type { GitHubFacts, LeanStateStore, RunnerRole } from "./types.js";

describe("Lean Factory Scout role, Lead charter, and reprioritization", () => {
  it("supports the read-only scout runner role with decoupled title and charter", () => {
    const role: RunnerRole = "scout";
    expect(runnerTitle(role, null)).toBe("Factory Scout");
    expect(runnerTitle(role, 204, "Verify depth-of-field shader change")).toBe(
      "#204 Scout: Verify depth-of-field shader change",
    );
    expect(scoutCharter).toContain("read-only");
    expect(scoutCharter).toContain("decoupled from Builder worktrees and issue claims");
    expect(scoutCharter).toContain("Never modify files");
  });

  it("enforces strict non-blocking factory-floor foreman discipline in the Lead charter", () => {
    const charter = leanConversationCharter("lead", {
      name: "Mira",
      repository: "terran-labs/mira",
    });
    expect(charter).toContain("rapid triage first");
    expect(charter).toContain("never run vitest, tsc, builds, browser captures");
    expect(charter).toContain("Scout");
    expect(charter).toContain("Builders");
  });

  it("orders derived stages by owner priorityOrder ahead of default priority/createdAt/number", () => {
    const facts: GitHubFacts = {
      repository: "terran-labs/mira",
      configCommit: "a".repeat(40),
      defaultBranch: "main",
      fetchedAt: "2026-12-06T12:00:00.000Z",
      issues: [
        {
          number: 10,
          title: "First created high priority",
          body: "",
          labels: ["factory:ready", "priority:high"],
          priority: true,
          createdAt: "2026-12-01T00:00:00.000Z",
          author: "owner",
          trust: { trusted: true, reason: "owner" },
        },
        {
          number: 20,
          title: "Later normal issue promoted by owner",
          body: "",
          labels: ["factory:ready"],
          priority: false,
          createdAt: "2026-12-05T00:00:00.000Z",
          author: "owner",
          trust: { trusted: true, reason: "owner" },
        },
        {
          number: 15,
          title: "Unranked normal issue",
          body: "",
          labels: ["factory:ready"],
          priority: false,
          createdAt: "2026-12-03T00:00:00.000Z",
          author: "owner",
          trust: { trusted: true, reason: "owner" },
        },
      ],
      leases: [],
      pulls: [],
      comments: {},
      presence: [],
    };
    const defaultOrder = [...deriveStages(facts, emptyLedger(), "srv_m2/prj_mira").keys()];
    expect(defaultOrder).toEqual([10, 15, 20]);

    const prioritizedLedger: IssueLedger = {
      ...emptyLedger(),
      priorityOrder: [20, 15],
    };
    const ownerOrder = [...deriveStages(facts, prioritizedLedger, "srv_m2/prj_mira").keys()];
    expect(ownerOrder).toEqual([20, 15, 10]);
  });

  it("reprioritizes issues through the owner-only factory.lean.reprioritize RPC and exposes priorityOrder in view", async () => {
    let ledger = emptyLedger();
    const state: LeanStateStore = {
      async read() {
        return structuredClone(ledger);
      },
      async mutate(_projectId, change) {
        const next = structuredClone(ledger);
        const result = await change(next);
        next.revision += 1;
        ledger = next;
        return result;
      },
    };
    const handlers = createLeanHandlers(
      (projectId) =>
        projectId === "prj_mira"
          ? ({
              projectId,
              installation: "srv_m2/prj_mira",
              state,
              holdsIntake: async () => true,
              status: async () => ({
                projectId,
                mode: "lean",
                installation: "srv_m2/prj_mira",
                revision: ledger.revision,
                lanes: [],
                issues: [],
                escalations: [],
                alerts: [],
              }),
              activity: { read: async () => [], append: async () => {} },
              intent: {
                read: async () => ({}),
                set: async () => ({}),
                listRules: async () => [],
                addRule: async () => ({ id: "r1", text: "", createdAt: "" }),
                removeRule: async () => false,
              },
              accept: async () => ({ ok: true }),
              sendBack: async () => ({ ok: true }),
              answer: async () => ({ ok: true }),
              decide: async () => ({ ok: true }),
              escalate: async () => ({ ok: true }),
              ask: async () => ({ ok: true }),
            } as never)
          : null,
      () => new Date("2026-12-06T12:00:00.000Z"),
      { ownerIngressReady: async () => true },
    );

    await expect(
      handlers.invokeSocket(
        factoryLeanReprioritize.name,
        { projectId: "prj_mira", issue: 20, position: "top" },
        { principalId: "owner", credential: "password" },
      ),
    ).rejects.toThrow("Unlock installation owner controls");

    await expect(
      handlers.invokeOwner(
        factoryLeanReprioritize.name,
        { projectId: "prj_mira", issue: 20, position: "top" },
        async () => true,
      ),
    ).resolves.toEqual({ priorityOrder: [20] });

    await expect(
      handlers.invokeOwner(
        factoryLeanReprioritize.name,
        { projectId: "prj_mira", issue: 15, position: "top" },
        async () => true,
      ),
    ).resolves.toEqual({ priorityOrder: [15, 20] });

    await expect(
      handlers.invokeOwner(
        factoryLeanReprioritize.name,
        { projectId: "prj_mira", issue: 20, position: "up" },
        async () => true,
      ),
    ).resolves.toEqual({ priorityOrder: [20, 15] });

    const view = (await handlers.invokeSocket(
      "factory.lean.view",
      { projectId: "prj_mira" },
      { principalId: "owner", credential: "password" },
    )) as { readiness?: { ownerReprioritize?: boolean }; priorityOrder?: number[] };
    expect(view.readiness?.ownerReprioritize).toBe(true);
    expect(view.priorityOrder).toEqual([20, 15]);
  });
});
