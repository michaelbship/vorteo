/**
 * Backtests the quota pace forecast against the usage history a daemon has recorded, so its
 * tuning is a measured choice. Prints aggregate errors only: no account, window or usage value.
 *
 *   npm run backtest:quota-pace -- [path/to/provider-usage-history.json]
 *
 * The history file defaults to `$PASEO_HOME/provider-usage-history.json`. From each moment the
 * daemon was reading, every rule forecasts the used percent some hours ahead from what was
 * recorded up to that moment, and is scored against what was recorded then. Moments are skipped
 * when a reset falls inside the horizon, when the daemon was not reading at either end, and in
 * the stretch before the first observed reset of each window, whose opening is not known.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PACE_TUNING, paceForecast } from "../src/services/quota-fetcher/usage.js";

type Point = [number, number];
interface Tuning {
  recentShare: number;
  recentWeight: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const WEEK = 168 * HOUR;
/** A fall of more than this between readings is a reset, full or partial. */
const RESET_DROP = 2;
/** A reading older than this does not describe the moment. */
const FRESH = 10 * MINUTE;

interface WindowClass {
  name: string;
  lengthMs: number;
  stepMs: number;
  horizonsH: number[];
}

const CLASSES: WindowClass[] = [
  { name: "five-hour", lengthMs: 5 * HOUR, stepMs: 10 * MINUTE, horizonsH: [1, 2] },
  { name: "weekly", lengthMs: WEEK, stepMs: 30 * MINUTE, horizonsH: [6, 24, 48] },
];

function classOf(windowId: string): WindowClass | null {
  if (/five_hour|session|5h/.test(windowId)) return CLASSES[0]!;
  if (/week|seven_day/.test(windowId)) return CLASSES[1]!;
  return null;
}

/** Index of the last point at or before `t`, or -1. */
function lastAtOrBefore(points: readonly Point[], t: number): number {
  let low = 0;
  let high = points.length - 1;
  if (high < 0 || points[0]![0] > t) return -1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (points[middle]![0] <= t) low = middle;
    else high = middle - 1;
  }
  return low;
}

/**
 * When the window holding reading `index` opened, from its observed reset: the last reading
 * still at the reset's level before use resumed. Null before the first observed reset.
 */
function openedAt(
  points: readonly Point[],
  resets: readonly number[],
  index: number,
): number | null {
  const start = resets.findLast((reset) => reset <= index);
  if (start === undefined) return null;
  let opened = start;
  for (let k = start; k <= index && points[k]![1] <= points[start]![1] + 0.5; k += 1) opened = k;
  return points[opened]![0];
}

interface Rule {
  name: string;
  tuning: Tuning | "average" | "none";
}

const RULES: Rule[] = [
  { name: "no further use", tuning: "none" },
  { name: "average since opened (before)", tuning: "average" },
];
for (const divisor of [56, 28, 14, 7, 4, 2]) {
  for (const recentWeight of [0, 0.25, 0.5, 0.75, 1]) {
    RULES.push({
      name: `recent 1/${divisor} of length, weight ${recentWeight}`,
      tuning: { recentShare: 1 / divisor, recentWeight },
    });
  }
}
const CHOSEN = RULES.find(
  (rule) =>
    typeof rule.tuning === "object" &&
    Math.abs(rule.tuning.recentShare - PACE_TUNING.recentShare) < 1e-9 &&
    rule.tuning.recentWeight === PACE_TUNING.recentWeight,
)!;

interface Sample {
  cls: string;
  horizonH: number;
  at: number;
  actual: number;
  predicted: number[];
}

function backtest(series: Record<string, Point[]>) {
  const samples: Sample[] = [];
  let windows = 0;
  let resetCount = 0;
  let first = Infinity;
  let last = -Infinity;
  for (const [key, points] of Object.entries(series)) {
    const cls = classOf(key.split("\u0000")[1] ?? "");
    if (!cls || !points.some((point, index) => index > 0 && point[1] > points[index - 1]![1]))
      continue;
    windows += 1;
    first = Math.min(first, points[0]![0]);
    last = Math.max(last, points[points.length - 1]![0]);
    const resets: number[] = [];
    for (let index = 1; index < points.length; index += 1) {
      if (points[index]![1] < points[index - 1]![1] - RESET_DROP) resets.push(index);
    }
    resetCount += resets.length;
    const end = points[points.length - 1]![0];
    for (let t = points[0]![0] + HOUR; t <= end; t += cls.stepMs) {
      const index = lastAtOrBefore(points, t);
      if (index < 0 || t - points[index]![0] > FRESH) continue;
      const opened = openedAt(points, resets, index);
      const used = points[index]![1];
      if (opened === null || used >= 99.5) continue;
      const input = {
        usedPct: used,
        resetsAt: new Date(opened + cls.lengthMs).toISOString(),
        lengthMs: cls.lengthMs,
        history: points.slice(0, index + 1),
        now: t,
      };
      // Every rule speaks at the same moments: those where the window's reset is still ahead.
      if (!paceForecast({ ...input, history: [] }) && t - opened >= cls.lengthMs) continue;
      const paces = RULES.map((rule) => {
        if (rule.tuning === "none") return 0;
        if (rule.tuning === "average")
          return paceForecast({ ...input, history: [] })?.pctPerHour ?? 0;
        return paceForecast(input, rule.tuning)?.pctPerHour ?? 0;
      });
      for (const horizonH of cls.horizonsH) {
        const target = t + horizonH * HOUR;
        const later = lastAtOrBefore(points, target);
        if (later < 0 || target > end || target - points[later]![0] > FRESH) continue;
        if (resets.some((reset) => reset > index && reset <= later)) continue;
        samples.push({
          cls: cls.name,
          horizonH,
          at: t,
          actual: points[later]![1],
          predicted: paces.map((pace) => Math.min(100, used + pace * horizonH)),
        });
      }
    }
  }
  return { samples, windows, resetCount, first, last };
}

/** Mean absolute error per rule in each window class and horizon. */
function errors(samples: readonly Sample[]) {
  const cells = new Map<string, { count: number; sums: number[] }>();
  for (const sample of samples) {
    const key = `${sample.cls} windows, ${sample.horizonH}h ahead`;
    const cell = cells.get(key) ?? { count: 0, sums: RULES.map(() => 0) };
    cell.count += 1;
    sample.predicted.forEach((value, rule) => {
      cell.sums[rule] = cell.sums[rule]! + Math.abs(value - sample.actual);
    });
    cells.set(key, cell);
  }
  return [...cells.entries()].map(([name, cell]) => ({
    name,
    count: cell.count,
    mae: cell.sums.map((sum) => sum / cell.count),
  }));
}

/** Each rule's error as a share of the old rule's, averaged over the cells. Lower is better. */
function relativeScores(cells: ReturnType<typeof errors>): number[] {
  const before = RULES.findIndex((rule) => rule.tuning === "average");
  return RULES.map(
    (_, rule) =>
      cells.reduce((sum, cell) => sum + cell.mae[rule]! / cell.mae[before]!, 0) / cells.length,
  );
}

function ranked(scores: readonly number[]): number[] {
  return scores.map((_, index) => index).sort((left, right) => scores[left]! - scores[right]!);
}

const file = process.argv[2] ?? join(process.env.PASEO_HOME ?? ".", "provider-usage-history.json");
const { series } = JSON.parse(readFileSync(file, "utf8")) as { series: Record<string, Point[]> };
const result = backtest(series);
const days = (result.last - result.first) / (24 * HOUR);
console.log(
  `History: ${days.toFixed(1)} days, ${result.windows} windows with use, ${result.resetCount} resets seen.`,
);

const cells = errors(result.samples);
const scores = relativeScores(cells);
const order = ranked(scores);
const before = RULES.findIndex((rule) => rule.tuning === "average");
const chosen = RULES.indexOf(CHOSEN);
const none = RULES.findIndex((rule) => rule.tuning === "none");
console.log(`\nMean absolute error in percentage points, ${result.samples.length} forecasts:`);
for (const cell of cells) {
  const place = ranked(cell.mae).indexOf(chosen) + 1;
  console.log(
    `  ${cell.name.padEnd(26)} ${String(cell.count).padStart(5)} forecasts | before ${cell.mae[before]!.toFixed(2).padStart(6)} | chosen ${cell.mae[chosen]!.toFixed(2).padStart(6)} (#${place} of ${RULES.length}) | no further use ${cell.mae[none]!.toFixed(2).padStart(6)}`,
  );
}
console.log(
  `\nError relative to the average since opened, averaged over those cells (lower is better):`,
);
for (const index of order.slice(0, 8)) {
  const mark = index === chosen ? "  <- chosen" : "";
  console.log(`  ${scores[index]!.toFixed(3)}  ${RULES[index]!.name}${mark}`);
}
console.log(
  `  ${scores[chosen]!.toFixed(3)}  chosen: ${CHOSEN.name}, #${order.indexOf(chosen) + 1}`,
);
console.log(`  ${scores[none]!.toFixed(3)}  ${RULES[none]!.name}`);

// Held out: tune on the first half of the recorded span, score on the second.
const middle = (result.first + result.last) / 2;
const early = relativeScores(errors(result.samples.filter((sample) => sample.at < middle)));
const lateCells = errors(result.samples.filter((sample) => sample.at >= middle));
const late = relativeScores(lateCells);
const pick = ranked(early)[0]!;
console.log(
  `\nHeld out: tuned on the first half, scored on the second (${lateCells.map((cell) => `${cell.name} ${cell.count}`).join(", ")}).`,
);
console.log(`  ${late[pick]!.toFixed(3)}  ${RULES[pick]!.name}, best on the first half`);
for (const index of order.slice(0, 4)) {
  console.log(
    `  ${late[index]!.toFixed(3)}  ${RULES[index]!.name}${index === chosen ? "  <- chosen" : ""}`,
  );
}
console.log(`  1.000  ${RULES[before]!.name}`);
