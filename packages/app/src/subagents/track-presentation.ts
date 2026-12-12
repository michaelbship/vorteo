import type { TFunction } from "i18next";
import type { AgentUsage } from "@getpaseo/protocol/agent-types";
import { formatTokenCount } from "@/components/context-window-meter.utils";
import type { ComposerTrackPillSegment } from "@/composer/tracks";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";
import {
  agentStateWord,
  deriveSidebarStateBucket,
  STATUS_BUCKET_ORDER,
} from "@/utils/sidebar-agent-state";
import type { SubagentRow } from "./select";
import { orderCardRows } from "@/card-list/order";
import { isFinishedSubagent } from "./archive-finished";
import { providerSubagentLifecycleStatus } from "./provider-store";

function subagentStatusBucket(row: SubagentRow): SidebarStateBucket {
  const status =
    row.kind === "provider" ? providerSubagentLifecycleStatus(row.status) : presentationStatus(row);
  return deriveSidebarStateBucket({
    status,
    // A worker waiting on a permission prompt still has an open turn.
    pendingPermissionCount: row.kind === "paseo" ? row.pendingPermissionCount : 0,
    requiresAttention: false,
  });
}

function presentationStatus(row: Extract<SubagentRow, { kind: "paseo" }>) {
  if (row.turn.phase === "open") return "running";
  return row.status === "running" ? "idle" : row.status;
}

export interface SubagentRowPresentationData {
  key: string;
  kind: "agent";
  label: string;
  subtitle: string;
  titleState: "ready" | "loading";
  statusBucket: SidebarStateBucket | null;
}

export function buildSubagentRowPresentationData(row: SubagentRow): SubagentRowPresentationData {
  // The task distinguishes siblings in a fan-out, so it names the row when present. Providers
  // own the compact secondary context because model, effort, and usage semantics differ.
  const description = resolveRowLabel(row.description);
  const title = resolveRowLabel(row.title);
  // Native task paths and their humanized titles describe the same task, not two labels.
  const repeatsTitle = Boolean(
    description &&
    title &&
    description
      .replace(/[_-]+/g, " ")
      .replace(/\s*\/\s*/g, " / ")
      .toLowerCase() === title.toLowerCase(),
  );
  const label = repeatsTitle ? title : (description ?? title);
  const secondaryTitle = description && !repeatsTitle ? title : null;
  const subtitle = resolveRowLabel(row.subtitle) ?? secondaryTitle;
  return {
    key: `${row.kind}_subagent_${row.id}`,
    kind: "agent",
    label: label ?? "",
    subtitle: subtitle ?? "",
    titleState: label ? "ready" : "loading",
    statusBucket: subagentStatusBucket(row),
  };
}

/** What the reader would do about a row, which is how the list is ordered and coloured. */
export type SubagentRowGroup = "needsYou" | "working" | "finished";

export function subagentRowGroup(row: SubagentRow): SubagentRowGroup {
  const bucket = buildSubagentRowPresentationData(row).statusBucket;
  if (bucket === "needs_input" || bucket === "failed") return "needsYou";
  if (bucket === "running") return "working";
  // A worker that has not started its first turn is neither running nor finished.
  return isFinishedSubagent(row) ? "finished" : "working";
}

/**
 * `finished` is the one meaning of "finished" in the card: the heading's count, the fold's label
 * and the quiet text all read it. A failed row has stopped too, but it is under `needsYou`, so
 * nothing calls it finished while it still asks for the reader.
 */
export type GroupedSubagentRows = Record<SubagentRowGroup, SubagentRow[]>;

/**
 * The best time a single snapshot gives for when a row entered its state. A working row uses its
 * turn's start; a stopped one its last activity; a working provider row its creation and a stopped
 * one the provider's last reported change. Last activity and the provider's change also move when
 * nothing about the state changes (a rename, a progress report), so the card keeps the first time
 * it saw for as long as the row stays in that state and run; see `retainSubagentEnteredAt`.
 */
export function subagentEnteredStateAt(
  row: SubagentRow,
  bucket: SidebarStateBucket | null,
): Date | null {
  if (row.kind === "provider") {
    return bucket === "running" ? row.createdAt : (row.updatedAt ?? null);
  }
  if (bucket === "running" && row.turn.phase === "open") {
    return row.turn.startedAt ?? row.lastActivityAt ?? null;
  }
  return row.lastActivityAt ?? null;
}

/**
 * The state a row is in, as a key that changes exactly when the row changes state: its section of
 * the card and its status within it. The status alone is not enough. A worker that is still
 * starting and one that has finished both read as done, but one sits under Working and the other
 * under Finished.
 */
export function subagentRowBand(row: SubagentRow): string {
  const bucket = buildSubagentRowPresentationData(row).statusBucket;
  return `${subagentRowGroup(row)}:${bucket ?? "none"}`;
}

/**
 * An entry time that no later change can move without a state change: an open turn's start, and a
 * working provider row's creation. These are read straight from the row and never kept.
 */
function stableSubagentEnteredAt(row: SubagentRow, bucket: SidebarStateBucket | null): Date | null {
  if (bucket !== "running") return null;
  if (row.kind === "provider") return row.createdAt;
  return row.turn.phase === "open" ? (row.turn.startedAt ?? null) : null;
}

/**
 * What a kept time belongs to: the row's state and, for a managed worker, a mark of its latest run,
 * so a worker that ran again while the card was not rendering (a hidden thread is frozen on web) is
 * placed by its new run instead of its old one. Every run changes the worker's reported token
 * counts, whoever prompted it; a rename does not. A message typed to the worker also counts, for
 * a provider that reports no usage. A worker with neither keeps its old time after an unseen run.
 */
function subagentEnteredAtIdentity(row: SubagentRow): string {
  if (row.kind !== "paseo") return subagentRowBand(row);
  const usage = row.usage;
  const run = [
    row.lastUserMessageAt?.getTime(),
    usage?.sessionTokens,
    usage?.inputTokens,
    usage?.cachedInputTokens,
    usage?.outputTokens,
  ].join("/");
  return `${subagentRowBand(row)}|${run}`;
}

/** The state and run each row was last seen in, and the time the card kept for its entry into it. */
export type SubagentEnteredAt = ReadonlyMap<string, { identity: string; enteredAt: Date | null }>;

/**
 * Carries each row's entry time forward while it stays in the same state and run, so a rename or
 * a progress report cannot move it. Stable times (an open turn's start, a working provider row's
 * creation) are read from the row every time. A row seen for the first time, or in a new state or
 * run, takes the snapshot's time. On first sight that is the most a snapshot can say: a row
 * already renamed before the card opened is placed by that later time. Rows that left the list
 * are dropped, so one that returns is placed afresh.
 */
export function retainSubagentEnteredAt(
  previous: SubagentEnteredAt,
  rows: readonly SubagentRow[],
): SubagentEnteredAt {
  const next = new Map<string, { identity: string; enteredAt: Date | null }>();
  for (const row of rows) {
    const key = subagentRowKey(row);
    const identity = subagentEnteredAtIdentity(row);
    const bucket = buildSubagentRowPresentationData(row).statusBucket;
    const stable = stableSubagentEnteredAt(row, bucket);
    const kept = previous.get(key);
    if (stable === null && kept && kept.identity === identity) {
      next.set(key, kept);
      continue;
    }
    next.set(key, { identity, enteredAt: stable ?? subagentEnteredStateAt(row, bucket) });
  }
  return next;
}

/**
 * Splits rows by group, then orders each the way every card list is ordered: a request before a
 * failure, and inside each state the newest first, by when the row entered it. Pass the times the
 * card kept (`retainSubagentEnteredAt`) so a row moves only when its state changes; without them,
 * each row's snapshot time is used.
 */
export function groupSubagentRows(
  rows: readonly SubagentRow[],
  enteredAt?: SubagentEnteredAt,
): GroupedSubagentRows {
  const groups: GroupedSubagentRows = { needsYou: [], working: [], finished: [] };
  for (const row of rows) groups[subagentRowGroup(row)].push(row);
  const orderOf = (row: SubagentRow) => {
    const bucket = buildSubagentRowPresentationData(row).statusBucket;
    const kept = enteredAt?.get(subagentRowKey(row));
    return { bucket, enteredAt: kept ? kept.enteredAt : subagentEnteredStateAt(row, bucket) };
  };
  return {
    needsYou: orderCardRows(groups.needsYou, orderOf),
    working: orderCardRows(groups.working, orderOf),
    finished: orderCardRows(groups.finished, orderOf),
  };
}

/**
 * The key a row is known by across renders, the same one its list item uses. The prefix keeps it
 * apart from the fold line's key in the same list.
 */
export function subagentRowKey(row: SubagentRow): string {
  return row.kind === "paseo"
    ? `row:${row.address.serverId}:${row.id}`
    : `row:${row.parentAgentId}:${row.id}`;
}

/**
 * Finished rows fold behind one line once there are more than this many and something is still
 * live. A few finished rows cost no more room than the line that would hide them.
 */
export const FINISHED_FOLD_THRESHOLD = 3;

export function foldsFinishedSubagents(groups: GroupedSubagentRows): boolean {
  const live = groups.needsYou.length + groups.working.length;
  return live > 0 && groups.finished.length > FINISHED_FOLD_THRESHOLD;
}

export function pageSubagentRows(
  groups: GroupedSubagentRows,
  visibleCount: number,
  finishedOpen: boolean,
) {
  const live = [...groups.needsYou, ...groups.working];
  const folds = foldsFinishedSubagents(groups);
  const showFold = folds && live.length <= visibleCount;
  const finishedRows = folds && !finishedOpen ? [] : groups.finished;
  // Opening the fold must reveal finished workers even when live rows fill the page.
  const minimumFinishedCount = showFold && finishedOpen ? FINISHED_FOLD_THRESHOLD + 1 : 0;
  const finished = finishedRows.slice(
    0,
    Math.max(minimumFinishedCount, visibleCount - live.length),
  );
  return {
    live: live.slice(0, visibleCount),
    showFold,
    finished,
    remaining: Math.max(0, live.length - visibleCount) + finishedRows.length - finished.length,
  };
}

/**
 * The state a worker is described as, in the words every thread uses. A provider's own sub-agent
 * runs once and ends, so it has no thread state and keeps the provider's status.
 */
export function subagentRowState(row: SubagentRow): SidebarStateBucket | null {
  return row.kind === "paseo" ? subagentStatusBucket(row) : null;
}

/**
 * Everything a row no longer prints beside its title: state, worker type, profile, model,
 * effort and usage. The row's tooltip shows these lines in order.
 */
export function buildSubagentRowDetails(t: TFunction, row: SubagentRow): string[] {
  const data = buildSubagentRowPresentationData(row);
  const state = row.kind === "paseo" ? data.statusBucket : null;
  const status = state ? agentStateWord(state, t) : t(`subagents.providerStatus.${row.status}`);
  // Provider rows are named by their task; the worker type ("Explore") is the other title.
  const workerType = row.kind === "provider" ? resolveRowLabel(row.title) : null;
  const lines = [
    status,
    workerType && workerType !== data.label && workerType !== data.subtitle ? workerType : null,
    data.subtitle || null,
    ...(row.kind === "paseo" ? describeSubagentUsage(row.usage) : []),
  ];
  return lines.filter((line): line is string => Boolean(line));
}

/** Token, context and cost lines for the latest reported usage. */
export function describeSubagentUsage(usage: AgentUsage | null | undefined): string[] {
  if (!usage) return [];
  const tokens = [
    usage.inputTokens !== undefined ? `${formatTokenCount(usage.inputTokens)} in` : null,
    usage.cachedInputTokens ? `${formatTokenCount(usage.cachedInputTokens)} cached` : null,
    usage.outputTokens !== undefined ? `${formatTokenCount(usage.outputTokens)} out` : null,
  ].filter(Boolean);
  const context =
    usage.contextWindowUsedTokens !== undefined && usage.contextWindowMaxTokens
      ? `Context ${formatTokenCount(usage.contextWindowUsedTokens)} / ${formatTokenCount(usage.contextWindowMaxTokens)}`
      : null;
  const cost = formatTrackCost(usage);
  return [tokens.length ? `Tokens ${tokens.join(" · ")}` : null, context, cost].filter(
    (line): line is string => Boolean(line),
  );
}

type ActiveStatusBucket = Exclude<SidebarStateBucket, "done">;

/** The sidebar's list order, minus the state that earns no mark. */
const ACTIVE_STATUS_BUCKET_ORDER = STATUS_BUCKET_ORDER.filter(
  (bucket): bucket is ActiveStatusBucket => bucket !== "done",
);

/** One state the pill reports, and how many children are in it. */
interface SubagentStatusCount {
  bucket: ActiveStatusBucket;
  count: number;
}

/** Everything the pill draws. Built together so no mark can end up next to another one's count. */
export interface SubagentPillPresentation {
  segments: ComposerTrackPillSegment[];
  accessibilityLabel: string;
}

/**
 * What the pill says about a fan-out, and which marks it says it with.
 *
 * A mark and a number sitting together answer the same question, so the pill cannot collapse a
 * mixed fan-out into the most urgent state the way a sidebar project row does: a red dot beside
 * "1 failed" over a child that is still working says the fan-out has stopped. Every state present
 * gets its own mark and its own count, in the order the sidebar's status groups list them.
 *
 * It stays one line because subagent rows never report "ready to review" — see
 * `buildSubagentRowPresentationData` — so the pill is three short segments at worst, and falls
 * back to naming what it opens once nothing is happening.
 */
export function buildSubagentPillPresentation(
  t: TFunction,
  rows: readonly SubagentRow[],
): SubagentPillPresentation {
  const counts = summarizeSubagentStatus(rows);
  if (counts.length === 0) {
    const label = totalLabel(t, rows.length);
    return { segments: [{ bucket: null, text: label }], accessibilityLabel: label };
  }
  const labels = counts.map(({ bucket, count }) => statusLabel(t, bucket, count));
  return {
    segments: counts.map(({ bucket }, index) => ({ bucket, text: labels[index] ?? "" })),
    // Marks separate the segments on screen; a screen reader needs the pause spelled out.
    accessibilityLabel: labels.join(", "),
  };
}

/** Wording comes from the sidebar's status groups — one name per state across the whole app. */
function statusLabel(t: TFunction, bucket: ActiveStatusBucket, count: number): string {
  switch (bucket) {
    case "running":
      return t("subagents.pillLabelWorking", { count });
    case "failed":
      return t("subagents.pillLabelFailed", { count });
    case "needs_input":
      return count === 1
        ? t("subagents.pillLabelNeedsInputOne")
        : t("subagents.pillLabelNeedsInputMany", { count });
    case "attention":
      return t("subagents.pillLabelReadyToReview", { count });
  }
}

/** Nothing is happening, so the pill is back to naming what it opens. */
function totalLabel(t: TFunction, total: number): string {
  return total === 1 ? t("subagents.pillLabelOne") : t("subagents.pillLabelMany", { count: total });
}

/**
 * Empty when every child is done: a finished fan-out is not worth a colour above the composer.
 */
function summarizeSubagentStatus(rows: readonly SubagentRow[]): SubagentStatusCount[] {
  const buckets = rows.map((row) => buildSubagentRowPresentationData(row).statusBucket);
  return ACTIVE_STATUS_BUCKET_ORDER.flatMap((bucket) => {
    const count = buckets.filter((candidate) => candidate === bucket).length;
    return count > 0 ? [{ bucket, count }] : [];
  });
}

export function countFinishedSubagents(rows: readonly SubagentRow[]): number {
  return rows.filter(isFinishedSubagent).length;
}

export function resolveRowLabel(title: string | null | undefined): string | null {
  if (typeof title !== "string") {
    return null;
  }
  const normalized = title.trim();
  if (!normalized) {
    return null;
  }
  if (normalized.toLowerCase() === "new agent") {
    return null;
  }
  return normalized;
}

/** The reported cost, or the daemon's estimate marked as one. */
function formatTrackCost(usage: AgentUsage): string | null {
  if (usage.totalCostUsd !== undefined) return `$${usage.totalCostUsd.toFixed(2)}`;
  if (usage.estimatedCostUsd !== undefined) {
    return `~$${usage.estimatedCostUsd.toFixed(2)} (estimate)`;
  }
  return null;
}
