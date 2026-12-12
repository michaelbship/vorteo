import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { DaemonPaidUsage } from "@getpaseo/protocol/installation-settings";
import type { ProviderUsage } from "@getpaseo/protocol/messages";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { createTestAgentClients } from "../../test-utils/fake-agent-client.js";
import { createProviderSnapshotManagerStub } from "../../test-utils/session-stubs.js";
import { AgentManager } from "../agent-manager.js";
import { AgentStorage } from "../agent-storage.js";
import { mayGoPastPlan } from "../account-order/paid-usage.js";
import { AccountQuotaGate } from "../usage-limit/account-quota-gate.js";
import { createAgentCommand } from "./create.js";

/**
 * The owner's own pick of an account (Settings › Accounts, "When a plan runs out"): a new thread
 * the owner pressed an account for may go past that account's plan on its readable paid usage,
 * under every setting, Wait included. Vorteo's own pick follows the setting.
 */
const logger = createTestLogger();

function codexReading(credits: number): ProviderUsage {
  const now = new Date().toISOString();
  return {
    providerId: "codex",
    providerLabel: "OpenAI",
    status: "available",
    fetchedAt: now,
    windows: [
      {
        id: "weekly",
        label: "Weekly",
        usedPct: 100,
        remainingPct: 0,
        resetsAt: new Date(Date.now() + 3 * 24 * 60 * 60_000).toISOString(),
      },
    ],
    balances: [{ id: "credits", label: "Credits", unit: "credits", remaining: credits }],
  } as ProviderUsage;
}

async function queuedTurnAdmitted(input: {
  accountChosenByOwner: boolean;
  /** The owner app's own new thread (session.ts isOwnerAppNewThread); true unless a test says. */
  routeProfile?: boolean;
  credits: number;
  paidUsage: DaemonPaidUsage;
}): Promise<boolean> {
  const workdir = mkdtempSync(join(tmpdir(), "owner-pick-paid-"));
  const storage = new AgentStorage(join(workdir, "agents"), logger);
  const agentManager = new AgentManager({
    clients: createTestAgentClients(),
    registry: storage,
    logger,
  });
  // Wired as bootstrap.ts wires it.
  agentManager.setAccountQuotaGate(
    new AccountQuotaGate({
      readCachedUsage: async () => ({
        fetchedAt: new Date().toISOString(),
        providers: [codexReading(input.credits)],
      }),
      readHeldThreads: (provider) => agentManager.readHeldThreadsForProvider(provider),
      resolveProviderType: (provider) => agentManager.resolveProviderType(provider),
      mayGoPastPlan: ({ provider, providerType, usage, ownerPicked }) =>
        mayGoPastPlan({
          paidUsage: input.paidUsage,
          providerId: provider,
          providerType,
          gateway: false,
          reading: usage,
          ownerPicked,
        }),
    }),
  );
  try {
    const { snapshot } = await createAgentCommand(
      {
        agentManager,
        agentStorage: storage,
        logger,
        providerSnapshotManager: createProviderSnapshotManagerStub().manager,
      },
      {
        kind: "session",
        config: {
          provider: "codex",
          cwd: workdir,
          ...(input.accountChosenByOwner ? { accountChosenByOwner: true } : {}),
        } as never,
        workspaceId: "ws-owner-pick",
        ...(input.routeProfile === false ? {} : { routeProfile: true }),
        labels: {},
        provisionalTitle: null,
        firstAgentContext: { attachments: [] },
      },
    );
    return await agentManager.admitQueuedMessageQuota(snapshot.id);
  } finally {
    agentManager.prepareForShutdown();
    await Promise.all(agentManager.listAgents().map((agent) => agentManager.closeAgent(agent.id)));
    await agentManager.flushForShutdown();
    await storage.flush();
    rmSync(workdir, { recursive: true, force: true });
  }
}

describe("the owner's own pick may go past the plan", () => {
  const wait: DaemonPaidUsage = { mode: "wait", accounts: {} };
  const pick: DaemonPaidUsage = { mode: "per-account", accounts: { codex: "pick" } };

  test("Wait, owner pressed the account, credits above 0: the queued turn runs", async () => {
    expect(
      await queuedTurnAdmitted({ accountChosenByOwner: true, credits: 12, paidUsage: wait }),
    ).toBe(true);
  });

  test("Per account on Only if I pick, owner pressed it: the queued turn runs", async () => {
    expect(
      await queuedTurnAdmitted({ accountChosenByOwner: true, credits: 12, paidUsage: pick }),
    ).toBe(true);
  });

  test("Wait, Vorteo's own pick: the queued turn waits for the plan", async () => {
    expect(
      await queuedTurnAdmitted({ accountChosenByOwner: false, credits: 12, paidUsage: wait }),
    ).toBe(false);
  });

  test("B1: the flag without the owner app's opt-in (CLI, agent, schedule): the queued turn waits", async () => {
    expect(
      await queuedTurnAdmitted({
        accountChosenByOwner: true,
        routeProfile: false,
        credits: 12,
        paidUsage: wait,
      }),
    ).toBe(false);
  });

  test("owner pressed it but the credits are at 0: the queued turn waits", async () => {
    expect(
      await queuedTurnAdmitted({ accountChosenByOwner: true, credits: 0, paidUsage: wait }),
    ).toBe(false);
  });
});
