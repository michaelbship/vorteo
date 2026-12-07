import { z } from "zod";
import type {
  ProviderUsage,
  ProviderUsageBalance,
  ProviderUsageTone,
  ProviderUsageWindow,
} from "../../server/messages.js";
import type { ProviderApiFetch } from "./provider.js";

const PROVIDER_HTTP_TIMEOUT_MS = 15_000;

export const ApiNumberSchema = z.coerce.number().finite();
export const ApiNullableNumberSchema = z.preprocess(
  (value) => (value == null ? null : value),
  ApiNumberSchema.nullable(),
);
export const ApiOptionalStringSchema = z.preprocess(
  (value) => (value == null ? undefined : value),
  z.coerce.string().optional(),
);

export function fetchProviderApi(
  fetchApi: ProviderApiFetch,
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  return fetchApi(input, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(PROVIDER_HTTP_TIMEOUT_MS),
  });
}

export function unavailableUsage(provider: {
  providerId: string;
  displayName: string;
  error?: string | null;
}): ProviderUsage {
  return {
    providerId: provider.providerId,
    displayName: provider.displayName,
    status: provider.error ? "error" : "unavailable",
    planLabel: null,
    windows: [],
    balances: [],
    details: [],
    error: provider.error ?? null,
  };
}

export function windowFromUsedPct(input: {
  id: string;
  label: string;
  utilizationPct: number | null | undefined;
  resetsAt?: string | null;
  tone?: ProviderUsageWindow["tone"];
  /** The window's full length; enables the pace projection when known. */
  windowMs?: number | null;
  now?: number;
}): ProviderUsageWindow {
  const usedPct = typeof input.utilizationPct === "number" ? input.utilizationPct : null;
  const window: ProviderUsageWindow = {
    id: input.id,
    label: input.label,
    usedPct,
    remainingPct: usedPct === null ? null : Math.max(0, 100 - usedPct),
    resetsAt: input.resetsAt ?? null,
  };
  if (input.tone) {
    window.tone = input.tone;
  }
  if (typeof input.windowMs === "number" && input.windowMs > 0) {
    window.lengthMs = input.windowMs;
  }
  const pace = paceProjection({
    usedPct,
    resetsAt: window.resetsAt ?? null,
    windowMs: input.windowMs,
    now: input.now ?? Date.now(),
  });
  if (pace) {
    window.runsOutAt = pace.runsOutAt;
    window.shortfallPct = pace.shortfallPct;
  }
  return window;
}

const HOUR_MS = 60 * 60_000;
/** Early in a window a few requests swing the rate wildly, so no projection before this. */
const PACE_MIN_ELAPSED_SHARE = 0.1;
const PACE_MIN_ELAPSED_MS = 15 * 60_000;

/** The reset in epoch ms, when it falls within one window length from now. */
function upcomingReset(
  resetsAt: string | null | undefined,
  windowMs: number | null | undefined,
  now: number,
): { resetMs: number; windowMs: number } | null {
  if (typeof windowMs !== "number" || !(windowMs > 0) || !resetsAt) return null;
  const resetMs = Date.parse(resetsAt);
  const untilReset = resetMs - now;
  if (!Number.isFinite(untilReset) || untilReset <= 0 || untilReset > windowMs) return null;
  return { resetMs, windowMs };
}

/** The window's average use per millisecond since it opened; null until it has run long enough. */
function averageSinceOpened(
  usedPct: number,
  reset: { resetMs: number; windowMs: number },
  now: number,
): number | null {
  const elapsed = reset.windowMs - (reset.resetMs - now);
  if (elapsed < Math.max(reset.windowMs * PACE_MIN_ELAPSED_SHARE, PACE_MIN_ELAPSED_MS)) return null;
  return Math.max(0, usedPct) / elapsed;
}

/** When `pctPerMs` spends what is left, and by how much it would overshoot, if before the reset. */
function runOut(
  usedPct: number,
  pctPerMs: number,
  resetMs: number,
  now: number,
): { runsOutAt: string; shortfallPct: number } | null {
  if (usedPct >= 100 || !(pctPerMs > 0)) return null;
  const runsOutMs = Math.round(now + (100 - usedPct) / pctPerMs);
  if (runsOutMs >= resetMs) return null;
  const runsOutAt = toIsoStringOrNull(runsOutMs);
  if (!runsOutAt) return null;
  const shortfallPct = Math.round((usedPct + pctPerMs * (resetMs - now) - 100) * 10) / 10;
  return { runsOutAt, shortfallPct };
}

/**
 * When the limit runs out if usage keeps its average rate since the window opened.
 * Returns null unless that happens before the reset: a window on track needs no warning.
 * `shortfallPct` is how far past the limit the same rate would reach by the reset.
 */
export function paceProjection(input: {
  usedPct: number | null;
  resetsAt: string | null;
  windowMs: number | null | undefined;
  now: number;
}): { runsOutAt: string; shortfallPct: number } | null {
  const { usedPct, now } = input;
  if (usedPct === null || usedPct <= 0 || usedPct >= 100) return null;
  const reset = upcomingReset(input.resetsAt, input.windowMs, now);
  if (!reset) return null;
  const pctPerMs = averageSinceOpened(usedPct, reset, now);
  return pctPerMs === null ? null : runOut(usedPct, pctPerMs, reset.resetMs, now);
}

/**
 * How the forecast weighs recent use against usual use. The recent stretch is this share of the
 * window's length: the last 42 hours of a weekly window, the last 75 minutes of a five-hour one.
 * The usual rate is the last full window length of recorded use. Both run across resets, so a
 * window that has just opened carries the account's pace instead of guessing from its first
 * minutes.
 *
 * Chosen by `scripts/quota-pace-backtest.ts` on one installation's recorded history in December
 * 2026: 6.3 days, seven windows in use, about 1,640 forecasts. All the weight on the recent
 * quarter ranked first of 32 rules on the whole history and was also the rule chosen on its first
 * half alone, which then cut the second half's error by 27% against the average since the window
 * opened, the daemon's projection before. A day ahead on weekly windows the error fell from 32 to
 * 14 points. Weighting the recent quarter 0.75 against the full window scored within 2%. A small
 * sample: rerun the script on a longer history before retuning.
 */
export const PACE_TUNING = { recentShare: 1 / 4, recentWeight: 1 } as const;

export interface PaceForecast {
  /** Percent of the window used per hour at the forecast pace. */
  pctPerHour: number;
  /** When the pace spends what is left, if before the reset; null when it lasts. */
  runsOutAt: string | null;
  /** How far past the limit the pace would reach by the reset; null when it lasts. */
  shortfallPct: number | null;
}

type UsagePoint = readonly [atMs: number, usedPct: number];

/** A fall larger than this between two readings is a reset; smaller ones are rounding. */
const RESET_FALL_PCT = 2;

/**
 * Use per millisecond over the last `spanMs`: the rise between each pair of readings, divided by
 * the time they cover. A pair straddling the span's start counts for the part inside it, its rise
 * spread evenly, so a gap in recording neither hides use nor stretches it over the whole gap. A
 * pair with a reset between them says nothing about what was used, so it counts neither way.
 */
function recordedRate(
  points: readonly UsagePoint[],
  spanMs: number,
  now: number,
): { pctPerMs: number; coveredMs: number } | null {
  const start = now - spanMs;
  let rise = 0;
  let coveredMs = 0;
  for (let index = points.length - 1; index > 0; index -= 1) {
    const [toAt, toUsed] = points[index]!;
    const [fromAt, fromUsed] = points[index - 1]!;
    if (toAt <= start) break;
    const lengthMs = toAt - fromAt;
    if (lengthMs <= 0 || toUsed < fromUsed - RESET_FALL_PCT) continue;
    const insideMs = toAt - Math.max(fromAt, start);
    rise += (Math.max(0, toUsed - fromUsed) * insideMs) / lengthMs;
    coveredMs += insideMs;
  }
  return coveredMs > 0 ? { pctPerMs: rise / coveredMs, coveredMs } : null;
}

const DAY_MS = 24 * HOUR_MS;

/**
 * A window's length from the name the daemon gave it, for providers that do not state one, such
 * as Grok and Kimi: the same reading of labels and IDs the app made before the daemon forecast.
 */
export function windowLengthFromName(
  window: Pick<ProviderUsageWindow, "id" | "label">,
): number | null {
  if (window.label.startsWith("Weekly")) return 7 * DAY_MS;
  if (window.label === "Daily") return DAY_MS;
  if (window.label === "Session") return 5 * HOUR_MS;
  const duration = /^(\d+)-(day|hour|minute|second)$/.exec(window.label);
  if (duration) {
    const units: Record<string, number> = {
      day: DAY_MS,
      hour: HOUR_MS,
      minute: 60_000,
      second: 1000,
    };
    const length = Number(duration[1]) * units[duration[2]!]!;
    if (length > 0 && Number.isFinite(length)) return length;
  }
  if (window.id === "five_hour" || window.id === "session") return 5 * HOUR_MS;
  if (window.id === "weekly" || window.id.startsWith("seven_day")) return 7 * DAY_MS;
  return null;
}

/**
 * The window's pace, blending its recent burst with its usual rate from the readings the daemon
 * records, and when that pace runs it out. Until a recent stretch has been recorded it falls back
 * to the average since the window opened, under the same early-window guard. Null without a
 * reading, a reset within one window length, or a known length: no pace can be stated.
 */
export function paceForecast(
  input: {
    usedPct: number | null | undefined;
    resetsAt: string | null | undefined;
    lengthMs: number | null | undefined;
    /** Recorded readings, oldest first, across resets; the newest is the current reading. */
    history: readonly UsagePoint[];
    now: number;
  },
  tuning: { recentShare: number; recentWeight: number } = PACE_TUNING,
): PaceForecast | null {
  const { usedPct, now } = input;
  if (typeof usedPct !== "number" || !Number.isFinite(usedPct)) return null;
  const reset = upcomingReset(input.resetsAt, input.lengthMs, now);
  if (!reset) return null;
  const recentMs = reset.windowMs * tuning.recentShare;
  const points = input.history.filter(([at]) => at <= now);
  const usual = points.length > 1 ? recordedRate(points, reset.windowMs, now) : null;
  let pctPerMs: number | null;
  if (usual && usual.coveredMs >= recentMs) {
    const recent = recordedRate(points, recentMs, now) ?? usual;
    pctPerMs = tuning.recentWeight * recent.pctPerMs + (1 - tuning.recentWeight) * usual.pctPerMs;
  } else {
    pctPerMs = averageSinceOpened(usedPct, reset, now);
  }
  if (pctPerMs === null) return null;
  const outcome = runOut(usedPct, pctPerMs, reset.resetMs, now);
  return {
    pctPerHour: Math.round(pctPerMs * HOUR_MS * 1e4) / 1e4,
    runsOutAt: outcome?.runsOutAt ?? null,
    shortfallPct: outcome?.shortfallPct ?? null,
  };
}

/**
 * The tone scale for anything measured against a known limit, windows and balances alike.
 *
 * Thresholds match `deriveTone` in the app's provider-usage/tone.ts, which is what the
 * client falls back to when a window arrives without a tone. Healthy is "ok" rather than
 * "default" because that is what every provider setting a tone has always sent, and it is
 * what the bars render today below their thresholds.
 */
export function toneFromUsedPct(usedPct: number | null | undefined): ProviderUsageTone {
  if (typeof usedPct !== "number") return "default";
  if (usedPct > 90) return "danger";
  if (usedPct >= 70) return "warning";
  return "ok";
}

/**
 * Tone for a balance with no known limit, where a percentage cannot be computed and the
 * only signal is whether anything is left. Prefer `toneFromUsedPct` when a limit exists:
 * this one stays "ok" until the balance is completely spent.
 */
export function balanceToneFromRemaining(
  remaining: number | null | undefined,
): ProviderUsageBalance["tone"] {
  if (typeof remaining !== "number") return "default";
  if (remaining <= 0) return "danger";
  return "ok";
}

/** Percentage of a limit consumed, or null when either side is unknown. */
export function usedPctOf(
  used: number | null | undefined,
  limit: number | null | undefined,
): number | null {
  if (typeof used !== "number" || typeof limit !== "number" || limit <= 0) return null;
  return (used / limit) * 100;
}

export function toIsoStringOrNull(timestampMs: number): string | null {
  const date = new Date(timestampMs);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
