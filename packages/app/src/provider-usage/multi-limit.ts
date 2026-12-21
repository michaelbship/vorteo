import { formatAmount } from "./format";
import {
  accountForModel,
  accountWideWindows,
  quotaWindowLengthMs,
  type QuotaAccount,
  type QuotaBalanceRow,
  type QuotaWindowRow,
} from "./global-quota";
import { claudeModelFamilyOf } from "./quota-reading";
import {
  accountRunway,
  formatShortMoment,
  modelLimits,
  RUNWAY_HORIZON_MS,
  runwaySummary,
  type Runway,
} from "./runway";
import { deriveTone } from "./tone";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** Show a burst window beside weekly when burst is at or below warning or at least this much tighter. */
const BURST_TIGHTER_GAP_PCT = 5;
const BURST_WARNING_PCT = 30;

export type MultiLimitTone = "default" | "warning" | "danger" | "muted";

export interface WindowReading {
  readonly tag: string;
  readonly pctText: string;
  readonly tone: MultiLimitTone;
  readonly detail: string;
}

export interface ModelCapReading {
  readonly family: string;
  readonly name: string;
  readonly valueText: string;
  readonly tone: MultiLimitTone;
  readonly detail: string;
}

export interface BurstNotch {
  readonly remaining: number;
  /** Fraction of the 7-day runway horizon where the short burst window resets. */
  readonly resetFraction: number;
  readonly tone: "warning" | "danger";
}

export interface AccountMultiLimit {
  readonly kind: "quiet" | "dual" | "credits" | "out" | "unknown";
  readonly quietText?: string;
  readonly quietTone?: MultiLimitTone;
  readonly burst?: WindowReading;
  readonly weekly?: WindowReading;
  readonly creditsText?: string;
  readonly creditsTone?: MultiLimitTone;
  readonly modelCap: ModelCapReading | null;
  readonly burstNotch: BurstNotch | null;
  readonly tooltipTitle: string;
  readonly tooltipDescription: string;
}

function limitTone(remaining: number): MultiLimitTone {
  if (remaining <= 0) return "danger";
  return deriveTone(100 - remaining) === "default" ? "default" : "warning";
}

function formatPctText(remaining: number): string {
  const rounded = Math.round(remaining);
  if (remaining > 0 && rounded === 0) return "<1%";
  return `${rounded}%`;
}

export function shortWindowTag(window: Pick<QuotaWindowRow, "id" | "label">): string {
  const length = quotaWindowLengthMs(window);
  if (length !== null) {
    if (length >= DAY_MS) return `${Math.round(length / DAY_MS)}d`;
    if (length >= HOUR_MS) return `${Math.round(length / HOUR_MS)}h`;
    return `${Math.max(1, Math.round(length / 60_000))}m`;
  }
  if (window.id === "five_hour" || window.id === "session") return "5h";
  if (window.id === "weekly" || window.id.startsWith("seven_day")) return "7d";
  return window.label;
}

type ReadWindow = QuotaWindowRow & { remaining: number };

function pickBurstAndWeekly(windows: readonly ReadWindow[]): {
  burst: ReadWindow | null;
  weekly: ReadWindow | null;
} {
  const shortWindows: ReadWindow[] = [];
  const longWindows: ReadWindow[] = [];
  for (const window of windows) {
    const length = quotaWindowLengthMs(window);
    if (length !== null && length <= DAY_MS) shortWindows.push(window);
    else longWindows.push(window);
  }
  const byLowest = (left: ReadWindow, right: ReadWindow) => left.remaining - right.remaining;
  return {
    burst: shortWindows.sort(byLowest)[0] ?? null,
    weekly: longWindows.sort(byLowest)[0] ?? null,
  };
}

function describeWindow(window: ReadWindow, now: number, timeZone?: string): string {
  const pct = formatPctText(window.remaining);
  const resets = formatShortMoment(window.resetsAt, now, timeZone);
  return resets ? `${window.label} ${pct} left · resets ${resets}` : `${window.label} ${pct} left`;
}

function compactAmount(amount: number, unit: QuotaBalanceRow["unit"]): string {
  const formatted = formatAmount(amount, unit);
  return unit === "usd" ? formatted.replace(/\.00$/, "") : formatted;
}

function formatCompactBalance(balance: QuotaBalanceRow): string {
  if (balance.remaining === null) return "";
  if (balance.limit !== null) {
    const rem = compactAmount(balance.remaining, balance.unit);
    const lim = compactAmount(balance.limit, balance.unit);
    if (balance.unit === "usd") return `${rem}/${lim}`;
    if (balance.unit === "credits") return `${rem}/${lim} cr`;
    return `${rem}/${lim}`;
  }
  const rem = compactAmount(balance.remaining, balance.unit);
  return balance.unit === "credits" ? `${rem} cr` : rem;
}

function describeBalance(balance: QuotaBalanceRow, now: number, timeZone?: string): string {
  const amount = formatCompactBalance(balance);
  const renews = formatShortMoment(balance.resetsAt, now, timeZone);
  return renews
    ? `${balance.label}: ${amount} left · renews ${renews}`
    : `${balance.label}: ${amount} left`;
}

function buildModelCap(
  account: QuotaAccount,
  runway: Runway,
  now: number,
  timeZone?: string,
  preferredModelId?: string | null,
): ModelCapReading | null {
  const limits = modelLimits(account, runway, now, timeZone);
  const preferredFamily = claudeModelFamilyOf(preferredModelId);
  if (preferredFamily) {
    const match = limits.chips.find((chip) => chip.family === preferredFamily);
    if (match) {
      const pctMatch = account.windows.find(
        (w) => w.modelFamily === preferredFamily && w.remaining !== null,
      );
      const valueText =
        pctMatch && pctMatch.remaining! > 0
          ? `${preferredFamily.charAt(0).toUpperCase() + preferredFamily.slice(1)} ${formatPctText(pctMatch.remaining!)}`
          : `${preferredFamily.charAt(0).toUpperCase() + preferredFamily.slice(1)} out`;
      return {
        family: match.family,
        name: preferredFamily.charAt(0).toUpperCase() + preferredFamily.slice(1),
        valueText,
        tone: match.tone,
        detail: match.text,
      };
    }
  }
  const first = limits.chips[0];
  if (!first) return null;
  const displayName = first.family.charAt(0).toUpperCase() + first.family.slice(1);
  const modelWindow = account.windows.find(
    (w) => w.modelFamily === first.family && w.remaining !== null,
  );
  const valueText =
    modelWindow && modelWindow.remaining! > 0
      ? `${displayName} ${formatPctText(modelWindow.remaining!)}`
      : `${displayName} out`;
  return {
    family: first.family,
    name: displayName,
    valueText,
    tone: first.tone,
    detail: first.text,
  };
}

function buildBurstNotch(
  burst: ReadWindow,
  weekly: ReadWindow,
  now: number,
  horizonMs: number,
): BurstNotch | null {
  if (weekly.remaining <= 0 || !burst.resetsAt) return null;
  const resetAt = Date.parse(burst.resetsAt);
  if (!Number.isFinite(resetAt) || resetAt <= now) return null;
  const fraction = Math.max(0.01, Math.min(1, (resetAt - now) / horizonMs));
  return {
    remaining: burst.remaining,
    resetFraction: fraction,
    tone: burst.remaining <= 0 ? "danger" : "warning",
  };
}

function deriveBalanceMultiLimit(
  account: QuotaAccount,
  runway: Runway,
  wide: readonly ReadWindow[],
  modelCap: ModelCapReading | null,
  summary: string,
  now: number,
  timeZone?: string,
): AccountMultiLimit | null {
  const capped =
    wide.length === 0
      ? account.balances.find((balance) => balance.limit !== null && balance.remaining !== null)
      : undefined;
  if (capped && capped.limit !== null && capped.remaining !== null) {
    const remainingPct = Math.max(0, Math.min(100, (100 * capped.remaining) / capped.limit));
    const detail = describeBalance(capped, now, timeZone);
    return {
      kind: "credits",
      creditsText: formatCompactBalance(capped),
      creditsTone: limitTone(remainingPct),
      modelCap,
      burstNotch: null,
      tooltipTitle: account.name,
      tooltipDescription: modelCap ? `${detail}\n${modelCap.detail}` : detail,
    };
  }
  if (runway.state === "credits" && account.credits !== null) {
    const creditBalance = account.balances.find((balance) => balance.remaining !== null);
    const creditsText = creditBalance
      ? formatCompactBalance(creditBalance)
      : `${formatAmount(account.credits, "credits")} cr`;
    return {
      kind: "credits",
      creditsText,
      creditsTone: "muted",
      modelCap,
      burstNotch: null,
      tooltipTitle: account.name,
      tooltipDescription: [summary, ...(modelCap ? [modelCap.detail] : [])].join("\n"),
    };
  }
  return null;
}

function deriveDualMultiLimit(
  account: QuotaAccount,
  wide: readonly ReadWindow[],
  modelCap: ModelCapReading | null,
  now: number,
  horizonMs: number,
  timeZone?: string,
): AccountMultiLimit | null {
  const { burst, weekly } = pickBurstAndWeekly(wide);
  if (!burst || !weekly || weekly.remaining <= 0) return null;
  const isTighter =
    burst.remaining <= BURST_WARNING_PCT ||
    burst.remaining <= weekly.remaining - BURST_TIGHTER_GAP_PCT;
  if (!isTighter) return null;
  const burstDetail = describeWindow(burst, now, timeZone);
  const weeklyDetail = describeWindow(weekly, now, timeZone);
  return {
    kind: "dual",
    burst: {
      tag: shortWindowTag(burst),
      pctText: formatPctText(burst.remaining),
      tone: limitTone(burst.remaining),
      detail: burstDetail,
    },
    weekly: {
      tag: shortWindowTag(weekly),
      pctText: formatPctText(weekly.remaining),
      tone: limitTone(weekly.remaining),
      detail: weeklyDetail,
    },
    modelCap,
    burstNotch: buildBurstNotch(burst, weekly, now, horizonMs),
    tooltipTitle: account.name,
    tooltipDescription: [burstDetail, weeklyDetail, ...(modelCap ? [modelCap.detail] : [])].join(
      "\n",
    ),
  };
}

/**
 * Classifies one account's active limits across 5-hour burst, 7-day weekly, model-specific caps,
 * prepaid/USD credits, and outage/waiting states. Healthy accounts stay quiet ("88% left"); dual
 * burst + weekly windows appear only when the short burst window is meaningfully tighter than weekly.
 */
export function deriveAccountMultiLimit(
  source: QuotaAccount,
  sourceRunway: Runway,
  now: number,
  options?: { timeZone?: string; activeModelId?: string | null; horizonMs?: number },
): AccountMultiLimit {
  const timeZone = options?.timeZone;
  const horizonMs = options?.horizonMs ?? RUNWAY_HORIZON_MS;
  const account = accountForModel(source, options?.activeModelId);
  const runway = account === source ? sourceRunway : accountRunway(account, now, horizonMs);
  const modelCap = buildModelCap(account, runway, now, timeZone, options?.activeModelId);
  const summary = runwaySummary(account, runway, now, timeZone);

  if (account.disconnected || runway.state === "unknown") {
    return {
      kind: "unknown",
      modelCap: null,
      burstNotch: null,
      tooltipTitle: account.name,
      tooltipDescription: summary,
    };
  }

  const wide = accountWideWindows(account.windows);
  const balanceLimit = deriveBalanceMultiLimit(
    account,
    runway,
    wide,
    modelCap,
    summary,
    now,
    timeZone,
  );
  if (balanceLimit) return balanceLimit;

  const dualLimit = deriveDualMultiLimit(account, wide, modelCap, now, horizonMs, timeZone);
  if (dualLimit) return dualLimit;

  if (runway.state === "out") {
    return {
      kind: "out",
      modelCap,
      burstNotch: null,
      tooltipTitle: account.name,
      tooltipDescription: [summary, ...(modelCap ? [modelCap.detail] : [])].join("\n"),
    };
  }

  const remaining = runway.segments[0]?.from ?? account.remaining ?? 0;
  const tooltipLines = [
    ...wide.map((window) => describeWindow(window, now, timeZone)),
    ...(modelCap ? [modelCap.detail] : []),
  ];
  return {
    kind: "quiet",
    quietText: `${formatPctText(remaining)} left`,
    quietTone: limitTone(remaining),
    modelCap,
    burstNotch: null,
    tooltipTitle: account.name,
    tooltipDescription: tooltipLines.length > 0 ? tooltipLines.join("\n") : summary,
  };
}
