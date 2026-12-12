import { describe, expect, it, vi } from "vitest";
import { createPrimaryGateRuntime } from "./gate-runtime.js";
import {
  isSecurityReviewApproved,
  readSecurityReviewEvidence,
  type ReviewLaunchEvidence,
  type SecurityReviewBinding,
} from "./review-evidence.js";
import type { LeanStateStore, RunnerRef } from "./types.js";

const HEAD = "a".repeat(40);
const CONFIG_COMMIT = "b".repeat(40);
const NOW = new Date("2026-12-06T12:00:00.000Z");

function runner(
  overrides: Partial<RunnerRef> & { agentId: string; role: RunnerRef["role"] },
): RunnerRef {
  return {
    account: "codex-1",
    accountDefinition: "codex-1",
    serverId: null,
    providerType: "codex",
    openedAt: NOW.toISOString(),
    attempt: 1,
    ...overrides,
  };
}

function launchSelection(builder: RunnerRef, reviewer: RunnerRef): ReviewLaunchEvidence {
  return {
    mode: "different-account",
    issue: 42,
    headSha: HEAD,
    at: NOW.toISOString(),
    builderAgentId: builder.agentId,
    builderAccount: builder.account!,
    builderAccountDefinition: builder.accountDefinition!,
    reviewerAgentId: reviewer.agentId,
    reviewerAccount: reviewer.account!,
    reviewerAccountDefinition: reviewer.accountDefinition!,
    daemonCreated: true,
    clean: true,
    nonChild: true,
    freshSession: true,
    candidates: [
      {
        account: reviewer.account!,
        accountDefinition: reviewer.accountDefinition!,
        reason: "selected",
      },
    ],
  };
}

function memoryState(): LeanStateStore {
  let stored: Record<string, unknown> = {};
  return {
    async read() {
      return structuredClone(stored) as never;
    },
    async mutate(_projectId, change) {
      const next = structuredClone(stored);
      const result = await change(next as never);
      stored = next;
      return result;
    },
  };
}

describe("Lean Factory configured provider policy", () => {
  it("accepts an independent Codex security review when expectedProviderType is codex and rejects mismatches", () => {
    const builder = runner({
      agentId: "builder-1",
      role: "lead",
      account: "codex-a",
      accountDefinition: "codex-a",
    });
    const primaryReviewer = runner({
      agentId: "reviewer-1",
      role: "reviewer",
      account: "codex-b",
      accountDefinition: "codex-b",
    });
    const securityReviewer = runner({
      agentId: "security-1",
      role: "reviewer",
      account: "codex-c",
      accountDefinition: "codex-c",
    });
    const binding: SecurityReviewBinding = {
      issue: 42,
      headSha: HEAD,
      purpose: "security-review",
      runner: securityReviewer,
      selection: launchSelection(builder, securityReviewer),
    };
    const reply = JSON.stringify({
      kind: "security-review",
      sha: HEAD,
      approved: true,
      sensitivePaths: ["server/index.ts"],
      findings: "Reviewed server/index.ts; no issues found.",
    });

    // Default ("claude") rejects a codex security reviewer
    expect(
      readSecurityReviewEvidence({
        issue: 42,
        headSha: HEAD,
        sensitivePaths: ["server/index.ts"],
        builder,
        primaryReviewer,
        binding,
        reply,
        reviewedAt: NOW.toISOString(),
      }),
    ).toBeNull();

    // Configured ("codex") accepts the independent codex security reviewer
    const evidence = readSecurityReviewEvidence({
      issue: 42,
      headSha: HEAD,
      sensitivePaths: ["server/index.ts"],
      builder,
      primaryReviewer,
      binding,
      expectedProviderType: "codex",
      reply,
      reviewedAt: NOW.toISOString(),
    });
    expect(evidence).not.toBeNull();
    expect(
      isSecurityReviewApproved(evidence, {
        issue: 42,
        headSha: HEAD,
        sensitivePaths: ["server/index.ts"],
        builder,
        primaryReviewer,
        binding,
        expectedProviderType: "codex",
      }),
    ).toBe(true);

    // Still rejects when security reviewer reuses primary reviewer session
    expect(
      isSecurityReviewApproved(evidence, {
        issue: 42,
        headSha: HEAD,
        sensitivePaths: ["server/index.ts"],
        builder,
        primaryReviewer: securityReviewer,
        binding,
        expectedProviderType: "codex",
      }),
    ).toBe(false);
  });

  it("reports actionable diagnostics when issueGates declare unsupported host or unprovisioned container boundaries", async () => {
    const hostGateRuntime = createPrimaryGateRuntime({
      projectId: "prj_mira",
      repository: "terran-labs/mira",
      state: memoryState(),
      primary: "srv_m2",
      here: "srv_m2",
      now: () => NOW,
      holdsPrimary: async () => true,
      approvedClaudeHead: async () => HEAD,
      readInputs: async () => ({
        issue: 42,
        repository: "terran-labs/mira",
        head: HEAD,
        configCommit: CONFIG_COMMIT,
        commands: [{ argv: ["npm", "run", "typecheck"], where: "host" }],
        hostedChecks: "passing",
        trusted: true,
        protectedPaths: [],
      }),
    });

    const hostResult = await hostGateRuntime.afterReview(42, HEAD);
    expect(hostResult).toEqual({
      kind: "parked",
      reason: "executor",
      detail: expect.stringContaining('where: "host"'),
    });
    if (hostResult.kind === "parked") {
      expect(hostResult.detail).toContain('where: "container"');
      expect(hostResult.detail).toContain("factory-gate-executor.json");
    }

    const containerGateRuntime = createPrimaryGateRuntime({
      projectId: "prj_mira",
      repository: "terran-labs/mira",
      state: memoryState(),
      primary: "srv_m2",
      here: "srv_m2",
      now: () => NOW,
      holdsPrimary: async () => true,
      approvedClaudeHead: async () => HEAD,
      readInputs: async () => ({
        issue: 42,
        repository: "terran-labs/mira",
        head: HEAD,
        configCommit: CONFIG_COMMIT,
        commands: [{ argv: ["npm", "run", "typecheck"], where: "container" }],
        hostedChecks: "passing",
        trusted: true,
        protectedPaths: [],
      }),
    });

    const containerResult = await containerGateRuntime.beforeReview(42, HEAD);
    expect(containerResult).toEqual({
      kind: "parked",
      reason: "executor",
      detail: expect.stringContaining('where: "container"'),
    });
    if (containerResult.kind === "parked") {
      expect(containerResult.detail).toContain("factory-gate-executor.json");
    }

    const unreviewedHostRuntime = createPrimaryGateRuntime({
      projectId: "prj_mira",
      repository: "terran-labs/mira",
      state: memoryState(),
      primary: "srv_m2",
      here: "srv_m2",
      now: () => NOW,
      holdsPrimary: async () => true,
      approvedClaudeHead: vi.fn(async () => null),
      readInputs: async () => ({
        issue: 42,
        repository: "terran-labs/mira",
        head: HEAD,
        configCommit: CONFIG_COMMIT,
        commands: [{ argv: ["npm", "run", "typecheck"], where: "host" }],
        hostedChecks: "passing",
        trusted: true,
        protectedPaths: [],
      }),
    });
    const reviewResult = await unreviewedHostRuntime.afterReview(42, HEAD);
    expect(reviewResult).toEqual({
      kind: "parked",
      reason: "review",
      detail: "Wait for approved review on the exact head before running Host gates.",
    });
  });
});
