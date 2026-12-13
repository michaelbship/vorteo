import type { ProviderUsage } from "@getpaseo/protocol/messages";
import type { ClaudeModelFamily, UsageLimitHold } from "@getpaseo/protocol/usage-limit";
import type { ProviderUsageListResult } from "../../../services/quota-fetcher/service.js";
import {
  antigravityTargetGroup,
  claudeModelFamily,
  type QuotaBucketHooks,
  usageForLaunchModel,
} from "../account-pool/model-windows.js";

/** Fallback hold duration when a usage stop reports no reset timestamp. */
export const USAGE_LIMIT_UNKNOWN_RESET_MS = 60 * 60 * 1000;
/** Grace period after a reported reset timestamp to match `UsageLimitResumeService`. */
export const USAGE_LIMIT_GRACE_MS = 2 * 60 * 1000;
/** Minimum cooldown between forced usage polls per provider while a waiter stays at 0%. */
export const FORCE_REFRESH_COOLDOWN_MS = 5 * 60 * 1000;

export type QuotaBucketKey =
  | "gemini"
  | "third_party"
  | `claude:${string}`
  | `provider:${string}`
  | "*";

export type AccountQuotaCheck =
  | { allowed: true }
  | {
      allowed: false;
      source: "live_stop" | "usage_hold" | "usage_telemetry";
      resetsAt?: string;
    };

export interface AccountQuotaGateOptions {
  readCachedUsage: (options?: { forceRefresh?: boolean }) => Promise<ProviderUsageListResult>;
  readHeldThreads: (provider: string) => Promise<Array<{ model?: string; hold: UsageLimitHold }>>;
  resolveProviderType: (provider: string) => string;
  resolveQuotaHooks?: (providerType: string) => QuotaBucketHooks | undefined;
  onQueueWake?: (agentId: string) => void;
  onProviderRecovered?: (provider: string) => void;
  /**
   * Paid usage past the plan (Settings › Accounts, "When a plan runs out"): may this account,
   * whose plan windows are used up, keep going on its credits or extra usage? `ownerPicked` is the
   * owner's own pick of the account for the thread. Only the plan windows are relaxed: a live
   * stop or a held thread (the provider itself refused) still blocks. Absent: never.
   */
  mayGoPastPlan?: (input: {
    provider: string;
    providerType: string;
    usage: ProviderUsage;
    ownerPicked: boolean;
  }) => boolean;
  now?: () => number;
  graceMs?: number;
  forceRefreshCooldownMs?: number;
}

interface LiveStopEntry {
  provider: string;
  bucket: QuotaBucketKey;
  untilMs: number;
  resetsAt?: string;
}

interface WaitingAgentEntry {
  provider: string;
  model?: string | null;
  resetsAt?: string;
  ownerPicked?: boolean;
}

export interface AccountQuotaCheckOptions {
  forceRefresh?: boolean;
  /** The owner picked this account for the thread himself (see `mayGoPastPlan`). */
  ownerPicked?: boolean;
}

/**
 * The quota bucket a `(providerType, model)` pair draws on: an Antigravity model group, a
 * Claude model family, a custom provider bucket (`provider:<bucket>`), or `"*"` when the provider
 * shares one pool or the model cannot be narrowed safely (for example orchestrator, or a model id
 * the Claude manifest does not know).
 */
export function quotaBucketKey(
  providerType: string,
  model: string | null | undefined,
  quotaBucketForModel?: (model: string | null | undefined) => string | null,
): QuotaBucketKey {
  if (providerType === "antigravity") return antigravityTargetGroup(model) ?? "*";
  if (providerType === "claude") {
    const family = claudeModelFamily(model);
    return family ? `claude:${family}` : "*";
  }
  const bucket = quotaBucketForModel?.(model)?.trim();
  return bucket ? `provider:${bucket}` : "*";
}

/**
 * The bucket a stop or hold covers. A Claude limit covers only the model family it named, and
 * only when that is the stopped thread's own family; any other Claude limit covers the account.
 */
function stopBucketKey(
  providerType: string,
  model: string | null | undefined,
  family: ClaudeModelFamily | undefined,
  quotaBucketForModel?: (model: string | null | undefined) => string | null,
): QuotaBucketKey {
  if (providerType !== "claude") return quotaBucketKey(providerType, model, quotaBucketForModel);
  return family && claudeModelFamily(model) === family ? `claude:${family}` : "*";
}

function bucketsOverlap(a: QuotaBucketKey, b: QuotaBucketKey): boolean {
  return a === "*" || b === "*" || a === b;
}

function liveStopKey(provider: string, bucket: QuotaBucketKey): string {
  return `${provider}::${bucket}`;
}

function latestFutureReset(
  windows: ProviderUsage["windows"],
  now: number,
  graceMs: number,
): string | undefined {
  let latestMs = Number.NEGATIVE_INFINITY;
  let latestIso: string | undefined;
  for (const window of windows) {
    if (!window.resetsAt) continue;
    const ms = Date.parse(window.resetsAt);
    if (Number.isFinite(ms) && ms + graceMs > now && ms > latestMs) {
      latestMs = ms;
      latestIso = window.resetsAt;
    }
  }
  return latestIso;
}

function resolveHoldEndMs(hold: UsageLimitHold, graceMs: number): number {
  if (hold.resetsAt) {
    const parsedReset = Date.parse(hold.resetsAt);
    if (Number.isFinite(parsedReset)) return parsedReset + graceMs;
  }
  const parsedStopped = Date.parse(hold.stoppedAt);
  return Number.isFinite(parsedStopped) ? parsedStopped + USAGE_LIMIT_UNKNOWN_RESET_MS : Number.NaN;
}

/**
 * Account-level gate answering whether a `(provider, model)` has headroom to start work.
 * Combines live turn stops, persisted unreleased holds, and cached 0% provider telemetry.
 */
export class AccountQuotaGate {
  private readonly now: () => number;
  private readonly graceMs: number;
  private readonly forceRefreshCooldownMs: number;
  private readonly liveStops = new Map<string, LiveStopEntry>();
  private readonly clearedBucketsAt = new Map<string, number>();
  private readonly lastForceRefreshAt = new Map<string, number>();
  private readonly waitingAgents = new Map<string, WaitingAgentEntry>();

  constructor(private readonly options: AccountQuotaGateOptions) {
    this.now = options.now ?? Date.now;
    this.graceMs = options.graceMs ?? USAGE_LIMIT_GRACE_MS;
    this.forceRefreshCooldownMs = options.forceRefreshCooldownMs ?? FORCE_REFRESH_COOLDOWN_MS;
  }

  recordLiveStop(
    provider: string,
    stop: { usageLimit?: { resetsAt?: string; claudeModelFamily?: ClaudeModelFamily } },
    model?: string | null,
  ): void {
    const now = this.now();
    const resetsAt = stop.usageLimit?.resetsAt;
    const parsedReset = resetsAt ? Date.parse(resetsAt) : Number.NaN;
    if (resetsAt && Number.isFinite(parsedReset) && parsedReset + this.graceMs <= now) {
      return;
    }
    const providerType = this.options.resolveProviderType(provider);
    const bucket = stopBucketKey(
      providerType,
      model,
      stop.usageLimit?.claudeModelFamily,
      this.modelBucketHook(providerType),
    );
    this.invalidateCompletionMarkers(provider, bucket);
    const key = liveStopKey(provider, bucket);
    const hasValidReset = Boolean(resetsAt && Number.isFinite(parsedReset));
    const untilMs = hasValidReset ? parsedReset + this.graceMs : now + USAGE_LIMIT_UNKNOWN_RESET_MS;
    const existing = this.liveStops.get(key);
    if (existing && existing.untilMs > untilMs) return;
    this.liveStops.set(key, {
      provider,
      bucket,
      untilMs,
      ...(hasValidReset && resetsAt ? { resetsAt } : {}),
    });
  }

  clearLiveStop(
    provider: string,
    model?: string | null,
    options?: { recordCompletion?: boolean },
  ): void {
    const now = this.now();
    const providerType = this.options.resolveProviderType(provider);
    const bucket: QuotaBucketKey =
      model !== undefined && model !== null
        ? quotaBucketKey(providerType, model, this.modelBucketHook(providerType))
        : "*";
    for (const [key, entry] of this.liveStops) {
      if (entry.provider !== provider) continue;
      if (bucket === "*" || bucketsOverlap(bucket, entry.bucket)) {
        this.liveStops.delete(key);
      }
    }
    if (options?.recordCompletion) {
      this.clearedBucketsAt.set(liveStopKey(provider, bucket), now);
    }
  }

  registerWaitingAgent(
    agentId: string,
    provider: string,
    model?: string | null,
    resetsAt?: string,
    ownerPicked?: boolean,
  ): void {
    this.waitingAgents.set(agentId, {
      provider,
      model,
      resetsAt,
      ...(ownerPicked ? { ownerPicked } : {}),
    });
  }

  clearWaitingAgent(agentId: string): void {
    this.waitingAgents.delete(agentId);
  }

  /**
   * Re-checks agents whose message queue paused on quota (including agents held solely by 0%
   * usage telemetry with no stored usageLimitHold) and wakes queues whose quota recovered.
   */
  async recheckWaitingAgents(onlyProvider?: string): Promise<void> {
    const now = this.now();
    const entries = [...this.waitingAgents.entries()].filter(
      ([, entry]) => onlyProvider === undefined || entry.provider === onlyProvider,
    );
    if (entries.length === 0) return;

    const refreshedProviders = new Set<string>();
    const recoveredProviders = new Set<string>();

    for (const [agentId, entry] of entries) {
      if (this.waitingAgents.get(agentId) !== entry) continue;
      const forceRefresh = this.shouldForceRefresh(entry, now, refreshedProviders);
      const verdict = await this.check(entry.provider, entry.model, {
        forceRefresh,
        ownerPicked: entry.ownerPicked === true,
      });
      if (!verdict.allowed) continue;
      if (this.waitingAgents.get(agentId) !== entry) continue;

      this.waitingAgents.delete(agentId);
      recoveredProviders.add(entry.provider);
      this.options.onQueueWake?.(agentId);
    }

    for (const provider of recoveredProviders) {
      this.options.onProviderRecovered?.(provider);
    }
  }

  async check(
    provider: string,
    model?: string | null,
    options?: AccountQuotaCheckOptions,
  ): Promise<AccountQuotaCheck> {
    const now = this.now();
    const providerType = this.options.resolveProviderType(provider);
    const hooks = this.options.resolveQuotaHooks?.(providerType);
    const modelBucket = hooks?.quotaBucketForModel
      ? (candidate: string | null | undefined) => hooks.quotaBucketForModel!(candidate)
      : undefined;
    const targetBucket = quotaBucketKey(providerType, model, modelBucket);

    const liveBlocked = this.checkLiveStops(provider, targetBucket, now);
    if (liveBlocked) return liveBlocked;

    const holdBlocked = await this.checkHeldThreads(
      provider,
      providerType,
      targetBucket,
      now,
      modelBucket,
    );
    if (holdBlocked) return holdBlocked;

    return this.checkCachedTelemetry(provider, providerType, model, now, options, hooks);
  }

  private modelBucketHook(
    providerType: string,
  ): ((model: string | null | undefined) => string | null) | undefined {
    const hooks = this.options.resolveQuotaHooks?.(providerType);
    return hooks?.quotaBucketForModel ? (model) => hooks.quotaBucketForModel!(model) : undefined;
  }

  private invalidateCompletionMarkers(provider: string, bucket: QuotaBucketKey): void {
    const prefix = `${provider}::`;
    for (const [key] of this.clearedBucketsAt) {
      if (!key.startsWith(prefix)) continue;
      const entryBucket = key.slice(prefix.length) as QuotaBucketKey;
      if (bucketsOverlap(bucket, entryBucket)) {
        this.clearedBucketsAt.delete(key);
      }
    }
  }

  private shouldForceRefresh(
    entry: WaitingAgentEntry,
    now: number,
    refreshedProviders: Set<string>,
  ): boolean {
    if (refreshedProviders.has(entry.provider) || !entry.resetsAt) return false;
    const resetMs = Date.parse(entry.resetsAt);
    if (!Number.isFinite(resetMs) || resetMs + this.graceMs > now) return false;
    const lastAt = this.lastForceRefreshAt.get(entry.provider);
    if (lastAt !== undefined && now - lastAt < this.forceRefreshCooldownMs) return false;
    refreshedProviders.add(entry.provider);
    this.lastForceRefreshAt.set(entry.provider, now);
    return true;
  }

  private isSupersededByCompletion(
    provider: string,
    bucket: QuotaBucketKey,
    stoppedAtMs: number,
  ): boolean {
    if (!Number.isFinite(stoppedAtMs)) return false;
    const prefix = `${provider}::`;
    for (const [key, clearedAt] of this.clearedBucketsAt) {
      if (!key.startsWith(prefix)) continue;
      const clearedBucket = key.slice(prefix.length) as QuotaBucketKey;
      if (bucketsOverlap(bucket, clearedBucket) && stoppedAtMs <= clearedAt) {
        return true;
      }
    }
    return false;
  }

  private checkLiveStops(
    provider: string,
    targetBucket: QuotaBucketKey,
    now: number,
  ): AccountQuotaCheck | null {
    let latestLiveStop: LiveStopEntry | null = null;
    for (const [key, entry] of this.liveStops) {
      if (entry.untilMs <= now) {
        this.liveStops.delete(key);
        continue;
      }
      if (entry.provider !== provider || !bucketsOverlap(targetBucket, entry.bucket)) continue;
      if (!latestLiveStop || entry.untilMs > latestLiveStop.untilMs) {
        latestLiveStop = entry;
      }
    }
    if (!latestLiveStop) return null;
    return {
      allowed: false,
      source: "live_stop",
      ...(latestLiveStop.resetsAt ? { resetsAt: latestLiveStop.resetsAt } : {}),
    };
  }

  private async checkHeldThreads(
    provider: string,
    providerType: string,
    targetBucket: QuotaBucketKey,
    now: number,
    quotaBucketForModel?: (model: string | null | undefined) => string | null,
  ): Promise<AccountQuotaCheck | null> {
    const heldThreads = await this.options.readHeldThreads(provider);
    let latestHoldMs = Number.NEGATIVE_INFINITY;
    let latestHoldEnd: string | undefined;
    for (const entry of heldThreads) {
      if (entry.hold.releasedAt) continue;
      const holdBucket = stopBucketKey(
        providerType,
        entry.model,
        entry.hold.claudeModelFamily,
        quotaBucketForModel,
      );
      if (!bucketsOverlap(targetBucket, holdBucket)) continue;
      if (this.isSupersededByCompletion(provider, holdBucket, Date.parse(entry.hold.stoppedAt))) {
        continue;
      }
      const endMs = resolveHoldEndMs(entry.hold, this.graceMs);
      if (!Number.isFinite(endMs) || endMs <= now) continue;
      if (endMs > latestHoldMs) {
        latestHoldMs = endMs;
        latestHoldEnd = entry.hold.resetsAt ?? new Date(endMs).toISOString();
      }
    }
    return latestHoldEnd ? { allowed: false, source: "usage_hold", resetsAt: latestHoldEnd } : null;
  }

  private async checkCachedTelemetry(
    provider: string,
    providerType: string,
    model: string | null | undefined,
    now: number,
    options?: AccountQuotaCheckOptions,
    hooks?: QuotaBucketHooks,
  ): Promise<AccountQuotaCheck> {
    let usageResult: ProviderUsageListResult;
    try {
      usageResult = await this.options.readCachedUsage({ forceRefresh: options?.forceRefresh });
    } catch {
      return { allowed: true };
    }
    const usage = usageResult.providers.find((entry) => entry.providerId === provider);
    if (!usage || usage.status !== "available") return { allowed: true };

    const scoped = usageForLaunchModel(usage, providerType, model, hooks);
    const exhausted = scoped.windows.filter((window) =>
      isWindowExhausted(window, now, this.graceMs),
    );
    if (exhausted.length === 0) return { allowed: true };
    const ownerPicked = options?.ownerPicked === true;
    if (this.options.mayGoPastPlan?.({ provider, providerType, usage, ownerPicked }))
      return { allowed: true };

    const resetsAt = latestFutureReset(exhausted, now, this.graceMs);
    return {
      allowed: false,
      source: "usage_telemetry",
      ...(resetsAt ? { resetsAt } : {}),
    };
  }
}

function isWindowExhausted(
  window: ProviderUsage["windows"][number],
  now: number,
  graceMs: number,
): boolean {
  const depleted = (window.usedPct ?? 0) >= 100 || window.remainingPct === 0;
  if (!depleted) return false;
  if (!window.resetsAt) return true;
  const resetMs = Date.parse(window.resetsAt);
  return !Number.isFinite(resetMs) || resetMs + graceMs > now;
}
