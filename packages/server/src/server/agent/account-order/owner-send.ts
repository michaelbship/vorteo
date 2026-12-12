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
import type { AccountOrderReading, AccountOrderSource } from "./shared-order.js";
import { decideMove, type MoveDecision, type RowFacts } from "./walk.js";

/** An account the owner placed in the order that can run a held thread's exact model. */
export interface EndOfOrderChoice {
  providerId: string;
  label: string;
  /** Why this account is only a manual choice: paid per use, a gateway, or no usage meter. */
  note?: string;
}

/** Told about each ordinary thread that has reached the end of the owner's order. */
export interface EndOfOrderListener {
  noteWaiting(input: {
    agentId: string;
    provider: string;
    model: string;
    earliestResetAt: string | null;
    choices: EndOfOrderChoice[];
  }): Promise<void>;
}

export interface AccountOrderTurnOptions {
  store: AccountOrderSource;
  endOfOrder?: EndOfOrderListener;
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

export function accountLabel(settings: MutableDaemonConfig, provider: string): string {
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

/** The move rule's full judgement of one thread now, or null when the rule does not apply. */
interface Judgement {
  view: ThreadView;
  order: Extract<AccountOrderReading, { kind: "stored" }>;
  settings: MutableDaemonConfig;
  source: ProviderOverride;
  model: string;
  usage: ProviderUsageListResult;
  rows: RowFacts[];
  decision: MoveDecision;
}

/** The saved order's move for this thread now, or null when it stays. */
async function evaluateMove(
  options: AccountOrderTurnOptions,
  view: ThreadView,
): Promise<Omit<OwnerMove, "agent"> | null> {
  const judged = await judgeMove(options, view);
  if (!judged) return null;
  const { decision } = judged;
  if (decision.kind === "wait" && view.id) await noteEndOfOrder(options, judged, decision);
  if (decision.kind !== "move") return null;
  return {
    source: judged.source,
    settings: judged.settings,
    revision: judged.order.revision,
    decision,
  };
}

async function judgeMove(
  options: AccountOrderTurnOptions,
  view: ThreadView,
): Promise<Judgement | null> {
  if (!ordinaryThread(view)) return null;
  const reading = await options.store.read();
  if (reading.kind !== "stored" || !reading.order.enabled) return null;

  const settings = options.getSettings();
  const providerType = safeProviderType(view.provider, settings);
  const model = view.model;
  // KNOWN-LIMITATION(paid-usage-mover-plan-only): automatic moves judge plan windows only and
  // ignore "When a plan runs out" (Settings › Accounts): a thread still moves off an account at 1%
  // left even when that account may go past its plan, and a destination counts as having room
  // only on its plan; accepted because the mover is Claude-only and moves between direct Claude
  // sign-ins, where the default leaves extra usage to the owner's pick, and moving early never
  // spends money; to close: pass the per-account paid-usage verdict (mayGoPastPlan) into the
  // walk, keep a thread on an account allowed past its plan instead of moving it, rank a
  // destination allowed past its plan after every one with plan room, and give the mover Codex
  // rows (a Codex thread is "unsupported" today).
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
    // The rows also name the accounts the owner may choose when every account is out.
    manualChoices: reading.order.afterLast === "ask",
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
  return { view, order: reading, settings, source, model, usage, rows, decision };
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

async function noteEndOfOrder(
  options: AccountOrderTurnOptions,
  judged: Judgement,
  decision: Extract<MoveDecision, { kind: "wait" }>,
) {
  const { view, model } = judged;
  const choices = endOfOrderChoices(judged);
  try {
    await options.endOfOrder?.noteWaiting({
      agentId: view.id,
      provider: view.provider,
      model,
      earliestResetAt: decision.earliestResetAt,
      choices,
    });
  } catch (error) {
    options.switchDependencies.logger.warn(
      { agentId: view.id, errorName: error instanceof Error ? error.name : "unknown" },
      "Could not record a thread held at the end of the account order",
    );
  }
}

/**
 * The accounts the owner may choose for a thread held at the end of the order: in the order,
 * ready, running the thread's exact model, and a manual route (paid, gateway or unmetered). Each
 * says plainly why it is manual, because choosing it may cost money or cannot be checked.
 */
function endOfOrderChoices(judged: Judgement): EndOfOrderChoice[] {
  const { view, model, settings, usage, rows } = judged;
  return rows
    .filter(
      (row) =>
        row.ready &&
        row.route === "manual" &&
        row.exactModel === model &&
        row.providerId !== view.provider,
    )
    .map((row) => ({
      providerId: row.providerId,
      label: accountLabel(settings, row.providerId),
      note: manualRouteNote(
        settings.providers?.[row.providerId],
        usage.providers.find((entry) => entry.providerId === row.providerId),
      ),
    }));
}

function manualRouteNote(
  binding: ProviderOverride | undefined,
  reading: ProviderUsage | undefined,
): string {
  if (!isDirectClaudeBinding(binding))
    return "Gateway or custom route: may cost money, and Vorteo can't check its usage.";
  const extra = reading?.details?.find(({ id }) => id === "extra_usage")?.value;
  if (extra !== undefined && extra !== "Disabled")
    return "Extra usage is on: this account may be billed per use.";
  return "No usage meter: Vorteo can't check how much is left.";
}

/** Whether a thread is still held at the end of the order now, and what it may move to. */
export interface EndOfOrderVerdict {
  held: boolean;
  choices: EndOfOrderChoice[];
}

/**
 * Judges one thread exactly as the move rule would now: held means the order is on with "Ask
 * me", the thread's own account is out and no account in the order has room. Works for loaded
 * and closed threads; an archived or missing thread is not held.
 */
export async function judgeEndOfOrder(
  options: AccountOrderTurnOptions,
  agentId: string,
): Promise<EndOfOrderVerdict> {
  const { agentManager, agentStorage } = options.switchDependencies;
  const view = await currentView(agentManager, agentStorage, agentId);
  const judged = view ? await judgeMove(options, view) : null;
  if (!judged || judged.decision.kind !== "wait" || judged.order.order.afterLast !== "ask")
    return { held: false, choices: [] };
  return { held: true, choices: endOfOrderChoices(judged) };
}

/** A loaded thread as it is now, else its saved record; an archived or missing thread has none. */
async function currentView(
  agentManager: AccountOrderTurnOptions["switchDependencies"]["agentManager"],
  agentStorage: AccountOrderTurnOptions["switchDependencies"]["agentStorage"],
  agentId: string,
): Promise<ThreadView | null> {
  const live = agentManager.getAgent(agentId);
  if (live) return liveView(live);
  const record = await agentStorage.get(agentId);
  return record && !record.archivedAt ? storedView(record) : null;
}

/**
 * Moves a held thread to the account the owner chose for threads at the end of the order. The
 * owner's answer is the authority for this one move; the account must still be in the order
 * and advertise the thread's exact model. Returns the stop the thread was held on, if any.
 * KNOWN-LIMITATION(account-order-manual-route-no-capacity-check): the chosen account is not
 * capacity-checked when the answer is applied, so an extra-usage account at its limit still
 * takes the thread and bills per use; accepted because it is the owner's explicit choice and
 * the option says it may be billed per use; to close: refuse or warn when the chosen account
 * reports no room at the moment of the move.
 */
export async function moveToOwnerChosenAccount(
  options: AccountOrderTurnOptions,
  input: { agentId: string; provider: string; explanation: string; returnAfter: string | null },
): Promise<OwnerChosenMove> {
  const { agentManager } = options.switchDependencies;
  const agent = agentManager.getAgent(input.agentId);
  if (!agent || !ordinaryIdleThread(agent) || agentManager.hasInFlightRun(input.agentId))
    return { outcome: "busy", stopKey: null };
  // The answer may arrive long after the question: judge the thread again now. It moves only if
  // its own account is still out, nothing in the order has room, moves are still on with "Ask
  // me", and the chosen account is still one it may take.
  const verdict = await judgeEndOfOrder(options, input.agentId);
  if (!verdict.held) return { outcome: "not-held", stopKey: null };
  if (!verdict.choices.some(({ providerId }) => providerId === input.provider))
    return { outcome: "not-eligible", stopKey: null };
  const model = agent.runtimeInfo?.model ?? agent.config.model;
  if (!model) return { outcome: "not-eligible", stopKey: null };
  const hold = agent.config.usageLimitHold;
  const stopKey = hold && !hold.releasedAt ? `${hold.stoppedAt}-${hold.attempts}` : null;
  const source = agent.provider;
  const result = await switchAgentProfileCommand(
    options.switchDependencies,
    { agentId: input.agentId, provider: input.provider, model, explanation: input.explanation },
    {
      includeResult: true,
      actor: { kind: "daemon", id: "account-order" },
      accountOrderReturnAfter: input.returnAfter,
      expectedQuotaModel: model,
      async validateScope({ provider }) {
        const live = agentManager.getAgent(input.agentId);
        if (provider !== source || !live || !ordinaryIdleThread(live))
          throw new ProfileSwitchError("The thread changed before the move.", "source-changed");
      },
    },
  );
  return { outcome: result.outcome === "switched" ? "moved" : "failed", stopKey };
}

/** What happened to one thread when the owner's end-of-order choice was applied. */
export interface OwnerChosenMove {
  outcome: "moved" | "not-held" | "not-eligible" | "busy" | "failed";
  /** The stop the thread was held on, when it moved off a limit stop. */
  stopKey: string | null;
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
  /**
   * Also judge accounts that can only be an explicit owner choice (gateway, paid or
   * setup-token), as manual routes. Automatic moves and the status read leave them out.
   */
  manualChoices?: boolean;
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
      const excluded = rowExclusion({
        providerId,
        provider,
        settings,
        source,
        thread,
        manualChoices: input.manualChoices === true,
      });
      if (excluded || !providerId || !provider)
        return { ref, providerId, excluded: excluded ?? "missing" };
      const measurement = usage.providers.find((entry) => entry.providerId === providerId);
      const ready =
        provider.enabled &&
        provider.status === "ready" &&
        !measurement?.authRecovery &&
        measurement?.credentialsMissing !== true;
      const direct = isDirectClaudeBinding(settings.providers?.[providerId]);
      const route = direct && isMeasuredSubscription(measurement) ? "subscription" : "manual";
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

export function offersModel(provider: ProviderSnapshotEntry, model: string): boolean {
  return filterSelectableAgentModels(provider.models).some(({ id }) => id === model);
}

/** Why the mover leaves a row out before judging it, or null when it judges it. */
function rowExclusion(input: {
  providerId: string | null;
  provider: ProviderSnapshotEntry | undefined;
  settings: MutableDaemonConfig;
  source: ProviderOverride | null;
  thread: ThreadView | null;
  manualChoices: boolean;
}): ExcludedRow["excluded"] | null {
  const { providerId, provider, settings, source, thread, manualChoices } = input;
  if (!providerId || !provider) return "missing";
  // KNOWN-LIMITATION(account-order-claude-only): only Claude accounts are judged, and only direct
  // full sign-ins move automatically; Codex and other families stay put; accepted because the
  // switch and usage readings are verified for Claude sign-ins only; to close: add each family's
  // capacity reading and switch checks.
  if (safeProviderType(providerId, settings) !== "claude") return "unsupported";
  const override = settings.providers?.[providerId];
  if (!override) return "unsupported";
  // A gateway or other non-subscription account is offered only as an explicit owner choice.
  if (
    !isDirectClaudeBinding(override) &&
    (!manualChoices || override.removed || override.enabled === false)
  )
    return "unsupported";
  const sameBinding = sameSignIn(source, override);
  return sameBinding && providerId !== thread?.provider ? "same-sign-in" : null;
}

/**
 * Whether two bindings are the same Claude sign-in: the same installation account or the same
 * config folder. Two bindings with neither are not the same sign-in.
 */
function sameSignIn(left: ProviderOverride | null, right: ProviderOverride): boolean {
  const account = left?.installationAccountId;
  const dir = left?.env?.CLAUDE_CONFIG_DIR;
  return (
    (account !== undefined && account === right.installationAccountId) ||
    (dir !== undefined && dir === right.env?.CLAUDE_CONFIG_DIR)
  );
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
    // A model gateway account is never a direct sign-in, whatever its environment says.
    override.gateway === undefined &&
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

export async function destinationStop(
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
