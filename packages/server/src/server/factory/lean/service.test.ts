import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { localAccountPolicy, projectGitHub } from "./bootstrap.js";
import type { ClaimState } from "../project/state.js";
import { boundPrivatePlan, makePrivatePlan, type PlanLedger } from "./private-plan.js";
import { createLeanStateStore } from "./state.js";
import { createLeanReconciler } from "./service.js";
import { createMergeGate } from "./merge-gate.js";
import { createMergeIntentStore } from "./merge-intent.js";
import type { IssueLedger } from "./issue-state.js";
import type { Acceptance, GitHubFacts, PullRef, RunnerRef, Verdict } from "./types.js";

it("creates only the assigned issue's pending rehearsal ref at its recorded base", async () => {
  const repository = "fixture/scratch";
  const route = `repos/${repository}/git/refs`;
  const baseSha = "a".repeat(40);
  const branch = "factory/issue-7";
  const body = { ref: `refs/heads/${branch}`, sha: baseSha };
  const calls: unknown[] = [];
  const backend = {
    async rest(method: string, target: string, payload?: unknown) {
      calls.push([method, target, payload]);
      return { status: 201, body: null };
    },
  };
  const intent: ClaimState = {
    branch,
    baseSha,
    status: "pending",
    attemptId: "attempt",
    startedAt: new Date(0).toISOString(),
    archivesAtClaim: [],
  };
  let saved: ClaimState | undefined;
  const rehearsal = async () => "review-rehearsal" as const;
  const client = projectGitHub(backend, repository, rehearsal, {
    issue: 7,
    readClaim: async () => saved,
  });
  const post = (request: typeof body) => client.rest("POST", route, request);
  await expect(post(body)).rejects.toThrow(/pending claim/);
  saved = intent;
  await post(body);
  for (const request of [
    { ...body, ref: "refs/heads/factory/issue-8" },
    { ...body, ref: "refs/tags/release" },
    { ...body, sha: "b".repeat(40) },
  ])
    await expect(post(request)).rejects.toThrow(/pending claim/);
  saved = { ...intent, status: "held" };
  await expect(post(body)).rejects.toThrow(/pending claim/);
  await expect(
    projectGitHub(backend, repository, rehearsal).rest("POST", route, body),
  ).rejects.toThrow(/pending claim/);
  expect(calls).toEqual([["POST", route, body]]);
  await projectGitHub(backend, repository, async () => "live").rest("POST", route, body);
  expect(calls).toHaveLength(2);
});

it.each([
  { role: "lead", provider: "claude", remaining: 35, buffer: 10, starts: false },
  { role: "lead", provider: "claude", remaining: 36, buffer: 10, starts: true },
  { role: "lead", provider: "codex", remaining: 26, buffer: 0, starts: true },
  { role: "reviewer", provider: "claude", remaining: 26, buffer: 0, starts: true },
  { role: "reviewer", provider: "claude", remaining: 25, buffer: 0, starts: false },
] as const)(
  "applies a $buffer point buffer for $role on $provider at $remaining percent",
  async ({ role, provider, remaining, buffer, starts }) => {
    const at = new Date("2026-11-27T18:00:00Z");
    const policy = localAccountPolicy(
      {
        serverId: "host",
        settings: () => MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false } }),
        readAuthority: async () => null,
        providerSnapshot: async () => [{ provider, enabled: true, status: "ready" }],
        runner: { agentManager: { usageLimitsByProvider: async () => new Map() } },
        factoryAccounts: { profileAccount: () => null },
      },
      "project",
      null,
      async () => ({
        fetchedAt: at.toISOString(),
        providers: [
          {
            providerId: provider,
            displayName: provider,
            planLabel: null,
            status: "available",
            windows: [{ id: "weekly", label: "Weekly", remainingPct: remaining }],
          },
        ],
      }),
    );
    const result = await policy({
      projectId: "project",
      serverId: null,
      role,
      providerType: provider,
      profileId: null,
      candidates: [
        { local: provider, placed: provider, definition: null, reason: null, until: NaN },
      ],
      builder: null,
      runners: {},
      now: () => at,
    });
    const decision = "parked" in result ? result.parked.accountPolicy : result.accountPolicy;
    expect(decision?.candidates[0]).toMatchObject({ floorPct: 25, reservedHeadroomPct: buffer });
    expect(decision?.provider).toBe(starts ? provider : null);
  },
);

it("claims a labeled issue and requests a pinned merge after local review and acceptance", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "lean-service-"));
  try {
    const state = createLeanStateStore(home);
    const projectId = "scratch";
    const here = "host/scratch";
    const at = new Date(0).toISOString();
    const facts: GitHubFacts = {
      issues: [
        {
          number: 1,
          title: "One change",
          labels: ["factory:ready"],
          trust: { trusted: true },
          heavy: false,
          priority: false,
          createdAt: at,
          plan: null,
          go: null,
          questions: [],
          sendBacks: [],
        },
      ],
      pulls: [],
      leases: [],
      verdicts: [],
      acceptances: [],
      defaultBranchSha: "base",
      readAt: at,
    };
    const checked: PullRef = { number: 2, headSha: "reviewed", checks: "passing" };
    let verdict: Verdict | undefined;
    let acceptance: Acceptance | undefined;
    const merged: string[] = [];
    const actions: string[] = [];
    const service = createLeanReconciler({
      projectId,
      state,
      now: () => new Date(at),
      facts: async () => facts,
      context: async () => ({
        here,
        now: new Date(at),
        lanesHeld: new Set(["merge", "intake"]),
        config: null,
        capacity: {
          runners: { open: 0, max: 3 },
          heavy: { running: false, waiting: 0, queueLimit: 1 },
          memory: { ok: true, reason: null },
        },
      }),
      async execute(action) {
        actions.push(action.kind === "open-runner" ? action.role : action.kind);
        if (action.kind === "claim") {
          facts.leases.push({
            issue: 1,
            branch: "factory/issue-1",
            installation: here,
            renewedAt: at,
            expiresAt: "2099-01-01",
            seenUnchangedSince: at,
            protocol: 1,
            released: false,
          });
        } else if (action.kind === "open-runner") {
          const role = action.role;
          const runner: RunnerRef = {
            role,
            agentId: role,
            serverId: null,
            account: role,
            accountDefinition: role,
            providerType: "fake",
            openedAt: at,
            attempt: 1,
          };
          await state.mutate(projectId, (ledger: IssueLedger) => {
            ledger.runners[role] = { ...runner, issue: 1, closedAt: null, closeReason: null };
            if (role === "lead")
              facts.issues[0].plan = { files: ["a"], commentId: 1, heavy: false, postedAt: at };
            if (role === "reviewer") {
              verdict = {
                sha: checked.headSha,
                approved: true,
                reviewer: runner,
                findings: null,
                source: "local-runner",
              };
              ledger.localVerdicts = { 1: verdict };
            }
            if (role === "foreman-op") {
              acceptance = {
                sha: checked.headSha,
                outcome: "accepted",
                improvements: [],
                session: role,
                source: "local-session",
                at,
              };
              ledger.acceptances[1] = [acceptance];
            }
          });
        } else if (action.kind === "send-go") {
          facts.issues[0].go = { files: action.files, at };
          facts.pulls.push({
            number: checked.number,
            head: checked.headSha,
            branch: facts.leases[0].branch,
            sameRepo: true,
            files: ["a"],
            checks: "pending",
            reviewEligible: true,
            mergeable: true,
            trustedThreadsOpen: 0,
            labels: [],
          });
        } else throw new Error("Unexpected action " + action.kind);
      },
      mergeGate: createMergeGate({
        here,
        currentMergeEpoch: async () => 1,
        fenceMerge: async (epoch) => epoch === 1,
        ...createMergeIntentStore(state, projectId, async (epoch) => epoch === 1),
        async read() {
          const pull = {
            ...checked,
            branch: facts.leases[0].branch,
            sameRepo: true,
            targetsDefaultBranch: true,
          };
          if (merged.length) return { kind: "merged", pull, mergeSha: "merged" };
          const { runners } = await state.read(projectId);
          return {
            kind: "open",
            pull,
            trust: facts.issues[0].trust,
            blocked: false,
            lease: facts.leases[0],
            ownerOnly: { checkedHeadSha: checked.headSha, touched: [] },
            checksHeadSha: checked.headSha,
            trustedThreadsOpen: 0,
            mergeable: true,
            lead: runners.lead,
            reviewer: runners.reviewer,
            verdict: verdict ?? null,
            acceptance: acceptance ?? null,
            acceptanceSession: runners["foreman-op"],
          };
        },
        async submit(target) {
          expect(target.headSha).toBe(facts.pulls[0].head);
          merged.push(target.headSha);
          return { kind: "submitted" };
        },
        async complete() {
          return { done: true };
        },
      }),
      async recordMerge() {
        facts.issues = [];
      },
    });
    for (let cycle = 0; cycle < 5; cycle++) await service.reconcile();
    expect(actions).toEqual(["claim", "lead", "send-go", "reviewer"]);
    expect(merged).toEqual([]);
    facts.pulls[0].checks = "passing";
    for (let cycle = 0; cycle < 3; cycle++) await service.reconcile();
    expect(actions).toEqual(["claim", "lead", "send-go", "reviewer", "foreman-op"]);
    expect(merged).toEqual(["reviewed"]);
  } finally {
    await rm(home, { force: true, recursive: true });
  }
});

it("only recovers the private plan for its assigned Builder, claim attempt and head", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "private-plan-"));
  try {
    const scope = {
      projectId: "project",
      repository: "owner/repo",
      installation: "host",
      issue: 1,
      branch: "factory/issue-1",
    };
    const at = "2026-11-28T12:00:00.000Z";
    const head = "a".repeat(40);
    const proposal = {
      issue: 1,
      approach: "private findings",
      tests: "unit",
      risks: "none",
      outOfScope: "other",
      files: ["src/one"],
      heavy: false,
    };
    const saved = makePrivatePlan(scope, "builder", "attempt", head, proposal, at);
    await createLeanStateStore(home).mutate(scope.projectId, (data: PlanLedger) => {
      data.runtimeClaims = {
        1: {
          branch: scope.branch,
          status: "held",
          attemptId: saved.attemptId,
          baseSha: head,
          startedAt: at,
          archivesAtClaim: [],
        },
      };
      data.runners.builder = {
        issue: 1,
        agentId: "builder",
        role: "lead",
        account: "builder",
        accountDefinition: "builder",
        providerType: "codex",
        openedAt: at,
        serverId: null,
        attempt: 1,
        closedAt: null,
        closeReason: null,
      };
      data.privatePlans = { 1: saved };
    });
    const recovered: PlanLedger = await createLeanStateStore(home).read(scope.projectId);
    expect(boundPrivatePlan(recovered, scope, head)).toEqual(saved);
    expect(boundPrivatePlan(recovered, scope, "b".repeat(40))).toBeNull();
    expect(boundPrivatePlan({ ...recovered, runners: {} }, scope, head)).toBeNull();
    recovered.runtimeClaims![1].attemptId = "replacement";
    expect(boundPrivatePlan(recovered, scope, head)).toBeNull();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
