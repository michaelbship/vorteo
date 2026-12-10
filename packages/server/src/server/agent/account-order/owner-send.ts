import { isDeepStrictEqual } from "node:util";
import { localInstallationProvider } from "@getpaseo/protocol/installation-settings";
import type { MutableDaemonConfig, ProviderUsage } from "@getpaseo/protocol/messages";
import type { ProviderOverride } from "@getpaseo/protocol/provider-config";
import type { ProviderUsageListResult } from "../../../services/quota-fetcher/service.js";
import { safeProviderType } from "../../system-project/launch-selection.js";
import { usageForLaunchModel } from "../account-pool/model-windows.js";
import { ProfileSwitchError, type ManagedAgent } from "../agent-manager.js";
import type { SerializableAgentConfig, StoredAgentRecord } from "../agent-storage.js";
import { filterSelectableAgentModels, type ProviderSnapshotEntry } from "../agent-sdk-types.js";
import {
  switchAgentProfileCommand,
  type ProfileSwitchDependencies,
} from "../profile-switch/command.js";
import { normalizeClaudeManifestModelId } from "../providers/claude/model-manifest.js";
import { claudeSignInMode } from "../providers/claude/sign-in-mode.js";
import { USAGE_LIMIT_UNKNOWN_RESET_MS } from "../usage-limit/account-quota-gate.js";
import { hasManagedWorkers } from "../worker-limit.js";
import type { AccountOrderStore } from "./store.js";
import { decideMove, type MoveDecision, type RowFacts } from "./walk.js";

export interface AccountOrderTurnOptions {
  store: Pick<AccountOrderStore, "read">;
  getSettings: () => MutableDaemonConfig;
  readUsage: () => ProviderUsageListResult | null;
  readProviders: (cwd: string) => Promise<ProviderSnapshotEntry[]>;
  switchDependencies: ProfileSwitchDependencies;
  now?: () => number;
}

/**
 * What the account check reads about a thread. A live thread and a saved record both provide it,
 * so a closed thread can be checked for a real move before anything loads it.
 */
export interface ThreadView {
  id: string;
  provider: string;
  cwd: string;
  model: string | null | undefined;
  config: Pick<
    SerializableAgentConfig,
    | "usageLimitHold"
    | "featureValues"
    | "controllerExecutionId"
    | "quotaReserve"
    | "quotaPausedAt"
    | "profileLaunch"
  >;
  internal?: boolean;
  managed: boolean;
  profileSwitches?: ManagedAgent["profileSwitches"];
}

export function liveView(agent: ManagedAgent): ThreadView {
  return {
    id: agent.id,
    provider: agent.provider,
    cwd: agent.cwd,
    model: agent.runtimeInfo?.model ?? agent.config.model,
    config: agent.config,
    internal: agent.internal,
    managed: Boolean(agent.owner || agent.workerGovernance),
    profileSwitches: agent.profileSwitches,
  };
}

function storedView(record: StoredAgentRecord): ThreadView {
  return {
    id: record.id,
    provider: record.provider,
    cwd: record.cwd,
    model: record.runtimeInfo?.model ?? record.config?.model,
    config: { ...record.config, featureValues: record.config?.featureValues ?? undefined },
    internal: record.internal,
    managed: Boolean(record.owner || record.workerGovernance),
    profileSwitches: record.profileSwitches,
  };
}

/**
 * True when the saved order would move this closed thread now. Reads only the saved record,
 * settings, cached usage and the provider snapshot, so callers can decide whether to load it.
 */
export async function hasAccountOrderCandidate(
  options: AccountOrderTurnOptions,
  record: StoredAgentRecord,
): Promise<boolean> {
  if (record.archivedAt) return false;
  const evaluated = await evaluateMove(options, storedView(record));
  return evaluated !== null;
}

function accountLabel(settings: MutableDaemonConfig, provider: string): string {
  const label = settings.providers?.[provider]?.label;
  return typeof label === "string" && label ? label : provider;
}

function moveReason(
  settings: MutableDaemonConfig,
  from: string,
  decision: Extract<MoveDecision, { kind: "move" }>,
): string {
  const label = accountLabel(settings, from);
  return decision.why === "out"
    ? `${label} reached its usage limit. The owner's account order selected the next eligible subscription.`
    : `${label} had ${decision.binding?.remainingPct ?? 0}% left in the limiting quota window. The owner's account order selected the next eligible subscription.`;
}

export interface NewThreadPlacement {
  provider: string;
  model: string;
  /** Recorded on the new thread before its first turn. */
  reason: string;
}

/**
 * Where an ordinary new thread should start when its configured account is at its limit: the
 * first eligible account in the owner's order, under the same rules as a move. Null keeps the
 * configured account.
 */
export async function placeNewThread(
  options: AccountOrderTurnOptions,
  input: {
    provider: string;
    model: string | null | undefined;
    cwd: string;
    featureValues?: Record<string, unknown> | null;
  },
): Promise<NewThreadPlacement | null> {
  const evaluated = await evaluateMove(options, {
    id: "",
    provider: input.provider,
    cwd: input.cwd,
    model: input.model,
    config: { featureValues: input.featureValues ?? undefined },
    managed: false,
  });
  if (!evaluated) return null;
  const { settings, decision } = evaluated;
  const to = decision.toProviderId;
  return {
    provider: to,
    model: decision.model,
    reason: `Vorteo started this scheduled thread on ${accountLabel(settings, to)} (${decision.model}). ${moveReason(settings, input.provider, decision)}`,
  };
}

/** Concurrent owner sends share their account check before either continues to normal dispatch. */
export function createAccountOrderTurnPreparer(options: AccountOrderTurnOptions) {
  const pending = new Map<string, Promise<void>>();
  return (agentId: string): Promise<void> => {
    const current = pending.get(agentId);
    if (current) return current;
    const preparation = prepareAccountOrderTurn(options, agentId)
      .catch((error: unknown) => {
        options.switchDependencies.logger.warn(
          { agentId, errorName: error instanceof Error ? error.name : "unknown" },
          "Could not prepare an automatic account move",
        );
      })
      .finally(() => pending.delete(agentId));
    pending.set(agentId, preparation);
    return preparation;
  };
}

export function ordinaryThread(thread: ThreadView): boolean {
  const { config } = thread;
  const managed = thread.internal || thread.managed || config.controllerExecutionId;
  const protectedTurn =
    config.quotaReserve || config.quotaPausedAt || hasManagedWorkers(config.profileLaunch);
  const optedOut = config.usageLimitHold?.optOut || config.usageLimitHold?.gaveUp;
  return !managed && !protectedTurn && !optedOut;
}

function ordinaryIdleThread(agent: ManagedAgent): boolean {
  const idle = agent.lifecycle === "idle" || agent.lifecycle === "error";
  return idle && agent.pendingPermissions.size === 0 && ordinaryThread(liveView(agent));
}

export function accountCooldowns(thread: ThreadView, nowMs: number): ReadonlyMap<string, number> {
  const cooldowns = new Map<string, number>();
  for (const { marker, accountOrderReturnAfter } of thread.profileSwitches ?? []) {
    if (marker.reason !== "auto" || accountOrderReturnAfter === undefined) continue;
    // Without a verified reset, the earlier account can still be selected manually.
    const reset = accountOrderReturnAfter === null ? Infinity : Date.parse(accountOrderReturnAfter);
    const provider = marker.from.provider;
    if (reset > nowMs) cooldowns.set(provider, Math.max(reset, cooldowns.get(provider) ?? 0));
  }
  return cooldowns;
}

async function prepareAccountOrderTurn(options: AccountOrderTurnOptions, agentId: string) {
  const { agentManager } = options.switchDependencies;
  const agent = agentManager.getAgent(agentId);
  if (!agent || !ordinaryIdleThread(agent) || agentManager.hasInFlightRun(agentId)) return;
  const evaluated = await evaluateMove(options, liveView(agent));
  if (!evaluated || agentManager.hasInFlightRun(agentId)) return;
  await applyOwnerMove(options, { agent, ...evaluated });
}

/** The saved order's move for this thread now, or null when it stays. */
async function evaluateMove(
  options: AccountOrderTurnOptions,
  view: ThreadView,
): Promise<Omit<OwnerMove, "agent"> | null> {
  if (!ordinaryThread(view)) return null;
  const reading = await options.store.read();
  if (reading.kind !== "stored" || !reading.order.enabled) return null;

  const settings = options.getSettings();
  const providerType = safeProviderType(view.provider, settings);
  const model = view.model;
  if (!model || providerType !== "claude" || normalizeClaudeManifestModelId(model) !== model)
    return null;
  const source = settings.providers?.[view.provider];
  if (!isDirectClaudeBinding(source) || view.config.featureValues?.fast_mode === true) return null;
  const usage = options.readUsage();
  if (!usage) return null;
  const nowMs = (options.now ?? Date.now)();
  const leftUntil = accountCooldowns(view, nowMs);
  if (leftUntil.has(view.provider)) return null;

  const providers = await options.readProviders(view.cwd);
  const rows = await readOwnerSendRows({
    options,
    references: reading.order.rows.map(({ account }) => account),
    thread: view,
    model,
    settings,
    source,
    usage,
    providers,
    nowMs,
  });
  const thread = { providerId: view.provider, providerType, model, leftUntil };
  const decision = decideMove({ order: reading.order, rows, thread, nowMs });
  if (decision.kind !== "move") return null;
  return { source, settings, revision: reading.revision, decision };
}

interface OwnerMove {
  agent: ManagedAgent;
  source: ProviderOverride;
  settings: MutableDaemonConfig;
  revision: number;
  decision: Extract<MoveDecision, { kind: "move" }>;
}

async function applyOwnerMove(
  options: AccountOrderTurnOptions,
  { agent, source, settings, revision, decision }: OwnerMove,
) {
  const { agentManager, logger } = options.switchDependencies;
  const agentId = agent.id;
  const target = decision.toProviderId;
  const targetBinding = structuredClone(settings.providers?.[target]);
  const sourceBinding = structuredClone(source);
  const explanation = moveReason(settings, agent.provider, decision);
  const result = await switchAgentProfileCommand(
    options.switchDependencies,
    { agentId, provider: target, model: decision.model, explanation },
    {
      includeResult: true,
      actor: { kind: "daemon", id: "account-order" },
      accountOrderReturnAfter: decision.fromResetsAt,
      expectedQuotaModel: decision.model,
      async validateScope({ provider }) {
        const latest = await options.store.read();
        const current = options.getSettings().providers ?? {};
        const expectedOrder = latest.kind === "stored" && latest.revision === revision;
        const expectedSource =
          provider === agent.provider && isDeepStrictEqual(current[provider], sourceBinding);
        const live = agentManager.getAgent(agentId);
        const eligible =
          live &&
          ordinaryIdleThread(live) &&
          (live.runtimeInfo?.model ?? live.config.model) === decision.model &&
          live.config.featureValues?.fast_mode !== true;
        if (
          !expectedOrder ||
          !expectedSource ||
          !eligible ||
          !isDeepStrictEqual(current[target], targetBinding)
        )
          throw new ProfileSwitchError("The account order or route changed.", "source-changed");
      },
    },
  );
  if (result.outcome !== "switched")
    logger.info({ agentId, refusalCode: result.refusalCode }, "Automatic account move refused");
}

interface OwnerSendRowsInput {
  options: Pick<AccountOrderTurnOptions, "switchDependencies">;
  references: readonly string[];
  /** The thread being moved, or null when describing the order without one. */
  thread: ThreadView | null;
  model: string;
  settings: MutableDaemonConfig;
  /** The thread's own binding; null without a thread. */
  source: ProviderOverride | null;
  usage: ProviderUsageListResult;
  providers: readonly ProviderSnapshotEntry[];
  nowMs: number;
}

/** A row the mover leaves out before judging it, and why. */
export interface ExcludedRow {
  readonly ref: string;
  readonly providerId: string | null;
  /** missing: names no account here; unsupported: not a direct Claude full sign-in; same-sign-in: another provider for the thread's own sign-in. */
  readonly excluded: "missing" | "unsupported" | "same-sign-in";
}

async function readOwnerSendRows(input: OwnerSendRowsInput): Promise<RowFacts[]> {
  const rows = await readOrderRows(input);
  return rows.filter((row): row is RowFacts => !("excluded" in row));
}

/** The facts the move rule judges, row by row, or why a row is left out. Shared with the status read. */
export async function readOrderRows(
  input: OwnerSendRowsInput,
): Promise<(RowFacts | ExcludedRow)[]> {
  const { options, references, thread, model, settings, source, usage, providers, nowMs } = input;
  const overrides = settings.providers ?? {};
  return Promise.all(
    references.map(async (ref): Promise<RowFacts | ExcludedRow> => {
      const providerId = localInstallationProvider(ref, overrides);
      const provider = providers.find((entry) => entry.provider === providerId);
      const excluded = rowExclusion({ providerId, provider, settings, source, thread });
      if (excluded || !providerId || !provider)
        return { ref, providerId, excluded: excluded ?? "missing" };
      const measurement = usage.providers.find((entry) => entry.providerId === providerId);
      const ready =
        provider.enabled &&
        provider.status === "ready" &&
        !measurement?.authRecovery &&
        measurement?.credentialsMissing !== true;
      const route = isMeasuredSubscription(measurement) ? "subscription" : "manual";
      const stop =
        thread && providerId === thread.provider
          ? sourceStop(thread, nowMs)
          : await destinationStop(
              options.switchDependencies.agentManager,
              providerId,
              model,
              ready && route === "subscription",
            );
      return {
        ref,
        providerId,
        providerType: "claude",
        ready,
        exactModel: offersModel(provider, model) ? model : null,
        route,
        usage: modelUsage(measurement, model),
        stop,
      };
    }),
  );
}

function offersModel(provider: ProviderSnapshotEntry, model: string): boolean {
  return filterSelectableAgentModels(provider.models).some(({ id }) => id === model);
}

/** Why the mover leaves a row out before judging it, or null when it judges it. */
function rowExclusion(input: {
  providerId: string | null;
  provider: ProviderSnapshotEntry | undefined;
  settings: MutableDaemonConfig;
  source: ProviderOverride | null;
  thread: ThreadView | null;
}): ExcludedRow["excluded"] | null {
  const { providerId, provider, settings, source, thread } = input;
  if (!providerId || !provider) return "missing";
  if (safeProviderType(providerId, settings) !== "claude") return "unsupported";
  const override = settings.providers?.[providerId];
  if (!isDirectClaudeBinding(override)) return "unsupported";
  const sameBinding =
    source !== null &&
    (source.installationAccountId === override.installationAccountId ||
      source.env?.CLAUDE_CONFIG_DIR === override.env?.CLAUDE_CONFIG_DIR);
  return sameBinding && providerId !== thread?.provider ? "same-sign-in" : null;
}

function modelUsage(reading: ProviderUsage | undefined, model: string): RowFacts["usage"] {
  if (reading?.status !== "available" || !reading.fetchedAt) return null;
  return {
    fetchedAt: reading.fetchedAt,
    windows: usageForLaunchModel(reading, "claude", model).windows,
  };
}

function isDirectClaudeBinding(
  override: ProviderOverride | undefined,
): override is ProviderOverride {
  const env = override?.env;
  return Boolean(
    override?.installationAccountId &&
    !override.removed &&
    override.enabled !== false &&
    !override.command &&
    env?.CLAUDE_CONFIG_DIR &&
    claudeSignInMode(env) === "full" &&
    (!env.ANTHROPIC_BASE_URL || env.ANTHROPIC_BASE_URL === "https://api.anthropic.com"),
  );
}

function isMeasuredSubscription(reading: ProviderUsage | undefined): boolean {
  return (
    reading?.status === "available" &&
    /^(?:Pro|Max)(?: |$)/.test(reading.planLabel ?? "") &&
    reading.details?.some(({ id, value }) => id === "extra_usage" && value === "Disabled") === true
  );
}

function sourceStop(thread: ThreadView, nowMs: number): RowFacts["stop"] {
  const hold = thread.config.usageLimitHold;
  if (!hold || hold.releasedAt) return null;
  const end = hold.resetsAt
    ? Date.parse(hold.resetsAt)
    : Date.parse(hold.stoppedAt) + USAGE_LIMIT_UNKNOWN_RESET_MS;
  return end > nowMs ? { resetsAt: hold.resetsAt ?? null } : null;
}

async function destinationStop(
  manager: ProfileSwitchDependencies["agentManager"],
  provider: string,
  model: string,
  mayQualify: boolean,
): Promise<RowFacts["stop"]> {
  if (!mayQualify) return null;
  const verdict = await manager.isAccountQuotaAllowed(provider, model);
  if (verdict.allowed || verdict.source === "usage_telemetry") return null;
  return { resetsAt: verdict.resetsAt ?? null };
}
