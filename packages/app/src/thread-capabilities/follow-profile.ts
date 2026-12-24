import type { AgentProfile } from "@getpaseo/protocol/agent-profile";
import { nodesAddedToProfiles, planFollowAddedNodes, type FixPlan } from "./model";
import type { HostAbilities, HostReview } from "./use-review-data";

/** A gained Node is offered to threads for this long, while the Host's Node list catches up. */
const PENDING_MS = 10 * 60_000;

interface Gain {
  added: Map<string, string[]>;
  at: number;
}

export interface FollowOutcome {
  granted: number;
  failed: number;
}

/**
 * Keeps open threads on a profile in step when that profile gains Nodes. It compares each reading
 * of a Host's profiles with the one before, so it acts only on a change it saw happen: a Node the
 * owner took off one thread earlier is not put back, and nothing is ever removed. Each thread is
 * tried once per gained Node; a refusal is reported, not retried.
 */
export function createProfileFollower(options: {
  apply: (plan: FixPlan, abilities: HostAbilities) => Promise<void>;
  report: (outcome: FollowOutcome) => void;
  now?: () => number;
}) {
  const { apply } = options;
  const now = options.now ?? Date.now;
  const known = new Map<string, readonly AgentProfile[]>();
  const gains = new Map<string, Gain[]>();
  const attempted = new Set<string>();
  let queue: Promise<void> = Promise.resolve();

  function pendingFor(serverId: string): Map<string, string[]> {
    const fresh = (gains.get(serverId) ?? []).filter((gain) => now() - gain.at < PENDING_MS);
    gains.set(serverId, fresh);
    const merged = new Map<string, string[]>();
    for (const gain of fresh) {
      for (const [profileId, nodeIds] of gain.added) {
        merged.set(profileId, [...new Set([...(merged.get(profileId) ?? []), ...nodeIds])]);
      }
    }
    return merged;
  }

  return function observe(review: HostReview, mayChange: boolean): void {
    if (!review.ready || !review.profiles) return;
    const previous = known.get(review.serverId);
    known.set(review.serverId, review.profiles);
    if (previous && previous !== review.profiles) {
      const added = nodesAddedToProfiles(previous, review.profiles);
      if (added.size > 0) {
        gains.set(review.serverId, [...(gains.get(review.serverId) ?? []), { added, at: now() }]);
      }
    }
    if (!mayChange) return;
    const plans = planFollowAddedNodes(review.reviews, pendingFor(review.serverId)).filter(
      (plan) => {
        const nodes = plan.changes.map((change) => change.nodeId).join(",");
        const key = `${plan.threadId}:${nodes}`;
        if (attempted.has(key)) return false;
        attempted.add(key);
        return true;
      },
    );
    if (plans.length === 0) return;
    const { abilities } = review;
    const earlier = queue;
    queue = (async () => {
      await earlier;
      const outcome: FollowOutcome = { granted: 0, failed: 0 };
      for (const plan of plans) {
        try {
          await apply(plan, abilities);
          outcome.granted += 1;
        } catch {
          outcome.failed += 1;
        }
      }
      options.report(outcome);
    })();
  };
}
