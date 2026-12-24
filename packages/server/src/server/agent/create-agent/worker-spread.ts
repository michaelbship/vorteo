import type { AccountOrder } from "@getpaseo/protocol/account-order";
import type { ReadProfileRouteFacts } from "./profile-route-launch.js";

/**
 * Spreads the workers a thread starts across accounts by headroom (owner decision, 23 December
 * 2026). It only changes the ORDER the router walks: the router still decides, with every rule
 * it has, whether an account may run the model now. So an account that is out, nearly out,
 * signed out, turned off or excluded is skipped exactly as before.
 *
 * The rule, for a launch that names no account:
 * 1. Accounts with a fresh usage reading and room for the model come first, highest score first.
 *    Score = headroom percent for that model / (workers placed there since that reading + 1).
 *    The first worker goes to the most headroom; a burst then divides in proportion to headroom
 *    instead of piling onto one account while the cached reading stays the same.
 * 2. Accounts with no usable reading come next, fewest placed workers first.
 * 3. Accounts the picker rules out come last. An account switched off for automatic placement
 *    or outside the quota pool is among them, so it is used only when nothing else can run.
 * Ties keep the owner's account order.
 */

/** What the headroom picker knows about one account for the model being launched. */
export interface WorkerSpreadCandidate {
  provider: string;
  eligibility: "eligible" | "known-low" | "unreadable" | "ineligible";
  /** The least room left in any window that limits this model, or null when unread. */
  remainingPct: number | null;
  readingAgeMs: number | null;
  exclusionReason: string | null;
}

/** Two readings this close in time are the same cached reading. */
const SAME_READING_MS = 5_000;
/** Placements against an account with no reading are forgotten after this long. */
const UNREAD_PLACEMENT_MS = 10 * 60 * 1000;

interface Placement {
  readingAt: number | null;
  firstAt: number;
  count: number;
}

/** Workers this Host placed on each account since that account's last fresh usage reading. */
export class WorkerSpreadLedger {
  private readonly placements = new Map<string, Placement>();

  placed(provider: string, readingAt: number | null, nowMs: number): number {
    const entry = this.placements.get(provider);
    return entry && sameReading(entry, readingAt, nowMs) ? entry.count : 0;
  }

  record(provider: string, readingAt: number | null, nowMs: number): void {
    const entry = this.placements.get(provider);
    if (entry && sameReading(entry, readingAt, nowMs)) entry.count += 1;
    else this.placements.set(provider, { readingAt, firstAt: nowMs, count: 1 });
  }
}

function sameReading(entry: Placement, readingAt: number | null, nowMs: number): boolean {
  if (entry.readingAt === null || readingAt === null)
    return (
      entry.readingAt === readingAt &&
      nowMs - entry.firstAt >= 0 &&
      nowMs - entry.firstAt < UNREAD_PLACEMENT_MS
    );
  return Math.abs(entry.readingAt - readingAt) < SAME_READING_MS;
}

/** The daemon's ledger. Tests pass their own. */
export const workerSpreadLedger = new WorkerSpreadLedger();

function readingTimeOf(candidate: WorkerSpreadCandidate, nowMs: number): number | null {
  return candidate.readingAgeMs === null ? null : nowMs - candidate.readingAgeMs;
}

/** Sort key: tier first (lower is earlier), then score (higher is earlier). */
function rank(
  candidate: WorkerSpreadCandidate | undefined,
  ledger: WorkerSpreadLedger,
  nowMs: number,
): { tier: number; score: number } {
  // An account the picker did not assess (another provider type) keeps the owner's order.
  if (!candidate) return { tier: 1, score: 0 };
  const placed = ledger.placed(candidate.provider, readingTimeOf(candidate, nowMs), nowMs);
  if (candidate.exclusionReason !== null) return { tier: 2, score: 0 };
  if (candidate.eligibility === "eligible" && candidate.remainingPct !== null)
    return { tier: 0, score: candidate.remainingPct / (placed + 1) };
  return { tier: 1, score: -placed };
}

/** The accounts in the order a worker launch should try them; `items` arrive in owner order. */
export function spreadByHeadroom<T>(
  items: readonly T[],
  providerOf: (item: T) => string | undefined,
  candidates: readonly WorkerSpreadCandidate[],
  ledger: WorkerSpreadLedger,
  nowMs: number,
): T[] {
  const byProvider = new Map(candidates.map((candidate) => [candidate.provider, candidate]));
  return items
    .map((item, index) => {
      const provider = providerOf(item);
      return {
        item,
        index,
        ...rank(provider ? byProvider.get(provider) : undefined, ledger, nowMs),
      };
    })
    .sort((a, b) => a.tier - b.tier || b.score - a.score || a.index - b.index)
    .map(({ item }) => item);
}

type RouteFacts = Awaited<ReturnType<ReadProfileRouteFacts>>;

export interface WorkerSpread {
  readFacts: ReadProfileRouteFacts;
  /** Counts the account the router chose, so the next launch in a burst sees it as taken. */
  record(provider: string): void;
}

/**
 * Wraps the router's facts reader for one worker launch. `readCandidates` is the linked-worker
 * headroom picker's view for the launch's first model; when it cannot answer, the owner's order
 * stands. A launch whose account the owner picked is left alone.
 */
export function spreadWorkerLaunch(input: {
  readFacts: ReadProfileRouteFacts;
  readCandidates: (
    choice: { model: string; provider?: string } | undefined,
  ) => Promise<readonly WorkerSpreadCandidate[] | undefined>;
  ledger?: WorkerSpreadLedger;
  now?: () => number;
}): WorkerSpread {
  const ledger = input.ledger ?? workerSpreadLedger;
  const now = input.now ?? Date.now;
  let seen: readonly WorkerSpreadCandidate[] = [];
  return {
    readFacts: async (request) => {
      const facts = await input.readFacts(request);
      if (request.explicitAccount) return facts;
      const candidates = await input.readCandidates(request.choices[0]).catch(() => undefined);
      if (!candidates?.length) return facts;
      seen = candidates;
      return reorder(facts, candidates, ledger, now());
    },
    record: (provider) => {
      // Nothing was spread (an owner pick, or no picker answer): there is nothing to count.
      if (seen.length === 0) return;
      const candidate = seen.find((entry) => entry.provider === provider);
      const nowMs = now();
      ledger.record(provider, candidate ? readingTimeOf(candidate, nowMs) : null, nowMs);
    },
  };
}

function reorder(
  facts: RouteFacts,
  candidates: readonly WorkerSpreadCandidate[],
  ledger: WorkerSpreadLedger,
  nowMs: number,
): RouteFacts {
  const providerByRef = new Map(facts.accounts.map((account) => [account.ref, account.providerId]));
  if (!facts.order) {
    const accounts = spreadByHeadroom(
      facts.accounts,
      (account) => account.providerId,
      candidates,
      ledger,
      nowMs,
    );
    return { ...facts, accounts };
  }
  const order: AccountOrder = {
    ...facts.order,
    rows: spreadByHeadroom(
      facts.order.rows,
      (row) => providerByRef.get(row.account) ?? row.account,
      candidates,
      ledger,
      nowMs,
    ),
  };
  return { ...facts, order };
}
