import { createHash } from "node:crypto";

import { CLAIM_TTL_MS } from "./claim-lock.js";
import type { ClaimedPush, TakeVerdict, WorkClaims } from "./work-claims.js";
import { workItemKey, type WorkItem } from "./work-item.js";

/**
 * The claims held by the runs of this daemon. It takes a claim for a run, renews it on a timer,
 * and says so once when the claim is lost. A run that loses its claim must close its steps and
 * end. It never carries on.
 */

/** One claim held by a run, or by one step of it. */
export interface RunClaim {
  runId: string;
  item: WorkItem;
  /**
   * The ticket of the step that holds it, when the claim lasts one step only. A job taken again
   * in a later try is then a new holding, so nothing left over from the first can use it.
   */
  step?: string;
}

export interface RunLocks {
  /**
   * Call before a run or a step starts. Called again for the same claim, it returns the claim
   * already taken. Call `resume` for a run that was at work before a restart.
   */
  take(claim: RunClaim): Promise<TakeVerdict>;
  /**
   * After a daemon start. True when the claim is still held, and it is renewed from then on.
   * False when it is lost, even if nobody else has it. Throws when it could not be read: neither
   * carry on nor end the run, and ask again.
   */
  resume(claim: RunClaim): Promise<boolean>;
  /** Pushes a branch together with the claim, so a run that lost the claim cannot land it. */
  push(claim: RunClaim, work: ClaimedPush): Promise<"pushed" | "lost">;
  /**
   * For an effect that cannot share a Git push, such as a comment or a merge through the API.
   * Reads the claim, then acts. This is weaker than `push`: the claim can lapse and be taken
   * between the two, or while the effect is on its way. So the effect must be safe to repeat, and
   * must do no harm when another holder makes it too.
   */
  actWhileHeld<T>(
    claim: RunClaim,
    effect: () => Promise<T>,
  ): Promise<{ kind: "done"; value: T } | { kind: "lost" }>;
  /** Call when the run or the step ended. Safe to call again, and after a restart. */
  release(claim: RunClaim): Promise<void>;
  /** Before a shutdown. Stops renewing and releases nothing, so `resume` finds the claims. */
  close(): Promise<void>;
}

export interface RunLocksOptions {
  /** The claims for an item, or null when this Host cannot claim items like it. */
  claimsFor(item: WorkItem): WorkClaims | null;
  now(): Date;
  /** Called once for each claim found lost while it was held here. */
  onLost(claim: RunClaim): void;
  /** A renewal did not get through. It is tried again until the claim runs out. */
  onProblem(claim: RunClaim, error: unknown): void;
}

/** Halfway, so an hour of failed renewals passes before a claim runs out. */
const RENEW_BEFORE_END_MS = CLAIM_TTL_MS / 2;
/** Each try may cost one of the Host's writes to GitHub, which are limited. */
const RETRY_AFTER_MS = 5 * 60 * 1000;

interface Hold {
  claim: RunClaim;
  expiresAtMs: number;
  timer: NodeJS.Timeout | null;
}

function keyOf({ runId, item, step }: RunClaim): string {
  return JSON.stringify([runId, step ?? null, workItemKey(item)]);
}

/**
 * The same claim always gets the same generation. After a crash between taking the claim and
 * writing that down, the run still knows its own claim, and no other run takes it for theirs.
 */
function generationOf(claim: RunClaim): string {
  const hex = createHash("sha256").update(keyOf(claim)).digest("hex");
  // The fixed digits mark a UUID made from other data (version 8).
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function createRunLocks(options: RunLocksOptions): RunLocks {
  const holds = new Map<string, Hold>();
  const turns = new Map<string, Promise<void>>();
  let closed = false;
  const now = () => options.now().getTime();

  /** One change to a claim at a time, so a renewal never moves it under a push. */
  function inTurn<T>(claim: RunClaim, action: () => Promise<T>): Promise<T> {
    const key = keyOf(claim);
    const result = (turns.get(key) ?? Promise.resolve()).then(action);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    turns.set(key, settled);
    void settled.then(() => {
      if (turns.get(key) === settled) turns.delete(key);
      return undefined;
    });
    return result;
  }

  function claimsOf(claim: RunClaim): WorkClaims {
    const claims = options.claimsFor(claim.item);
    if (!claims) throw new Error("This Host cannot claim this work item.");
    return claims;
  }

  function drop(claim: RunClaim): boolean {
    const hold = holds.get(keyOf(claim));
    if (hold?.timer) clearTimeout(hold.timer);
    return holds.delete(keyOf(claim));
  }

  function lose(claim: RunClaim): void {
    if (drop(claim)) options.onLost(claim);
  }

  function renewAt(hold: Hold, atMs: number): void {
    if (hold.timer) clearTimeout(hold.timer);
    hold.timer = null;
    if (closed) return;
    hold.timer = setTimeout(
      () => void inTurn(hold.claim, () => renew(hold)),
      Math.max(0, Math.min(atMs, hold.expiresAtMs) - now()),
    );
    hold.timer.unref();
  }

  function keep(claim: RunClaim, expiresAtMs: number): void {
    const hold = holds.get(keyOf(claim)) ?? { claim, expiresAtMs, timer: null };
    hold.expiresAtMs = expiresAtMs;
    holds.set(keyOf(claim), hold);
    renewAt(hold, expiresAtMs - RENEW_BEFORE_END_MS);
  }

  /** Call in turn. Never throws. */
  async function renew(hold: Hold): Promise<void> {
    const { claim } = hold;
    if (closed || holds.get(keyOf(claim)) !== hold) return;
    try {
      const verdict = await claimsOf(claim).renew(claim.item, generationOf(claim));
      if (verdict.kind === "lost") lose(claim);
      else keep(claim, verdict.expiresAtMs);
    } catch (error) {
      options.onProblem(claim, error);
      // Nothing may be pushed once the claim has run out, whether or not anyone took it.
      if (now() >= hold.expiresAtMs) lose(claim);
      else renewAt(hold, now() + RETRY_AFTER_MS);
    }
  }

  return {
    take(claim) {
      return inTurn(claim, async () => {
        if (closed) return { kind: "refused", reason: "Vorteo is shutting down." };
        const claims = options.claimsFor(claim.item);
        if (!claims) return { kind: "refused", reason: "This Host cannot claim this work item." };
        const verdict = await claims.take(claim.item, generationOf(claim));
        if (verdict.kind === "taken") keep(claim, verdict.expiresAtMs);
        return verdict;
      });
    },
    resume(claim) {
      return inTurn(claim, async () => {
        const verdict = await claimsOf(claim).check(claim.item, generationOf(claim));
        if (verdict.kind === "lost") return false;
        keep(claim, verdict.expiresAtMs);
        return true;
      });
    },
    push(claim, work) {
      return inTurn(claim, async () => {
        const outcome = await claimsOf(claim).push(claim.item, generationOf(claim), work);
        if (outcome === "lost") lose(claim);
        return outcome;
      });
    },
    async actWhileHeld(claim, effect) {
      // Only the check waits its turn. A slow effect must not hold up a renewal.
      const verdict = await inTurn(claim, () =>
        claimsOf(claim).check(claim.item, generationOf(claim)),
      );
      if (verdict.kind === "lost") {
        lose(claim);
        return { kind: "lost" };
      }
      return { kind: "done", value: await effect() };
    },
    release(claim) {
      drop(claim);
      return inTurn(claim, async () => {
        // A renewal that was under way may have kept it again.
        drop(claim);
        await claimsOf(claim).release(claim.item, generationOf(claim));
      });
    },
    async close() {
      closed = true;
      for (const hold of holds.values()) if (hold.timer) clearTimeout(hold.timer);
      await Promise.all(turns.values());
    },
  };
}
