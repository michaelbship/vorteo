import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "pino";
import {
  FactoryShadowObservationSchema,
  type FactoryShadowObservation,
} from "@getpaseo/server/factory-lean";
import { projectFactoryClaimBranch } from "@getpaseo/server/factory-project";
import { writeJsonFileAtomic } from "../../atomic-file.js";
import type { GitHubFacts, PullFacts, RunnerRole } from "./types.js";
import type { IssueLedger } from "./issue-state.js";

export type ShadowMode = FactoryShadowObservation["mode"];
type Observation = Omit<FactoryShadowObservation, "mode" | "observedAt">;
export type ObserveShadow = (
  mode: ShadowMode,
  observations: readonly Observation[],
) => Promise<void>;

const maxEntries = 250;
const storedObservations = FactoryShadowObservationSchema.array().max(maxEntries);

function identity(entry: FactoryShadowObservation): string {
  return JSON.stringify([
    entry.mode,
    entry.issue,
    entry.head,
    entry.decision,
    entry.reason,
    entry.decidedAt,
  ]);
}

interface ShadowObservationStoreOptions {
  home: string;
  now: () => Date;
  logger: Pick<Logger, "warn">;
}

/** Separate from the operational ledger so observing cannot advance its revision or acquire authority. */
export function createShadowObservationStore({ home, now, logger }: ShadowObservationStoreOptions) {
  const tails = new Map<string, Promise<void>>();
  function file(projectId: string, repository: string) {
    if (!/^[\w.-]+$/u.test(projectId)) throw new Error("Invalid Factory project ID.");
    const repositoryKey = createHash("sha256").update(repository.toLowerCase()).digest("hex");
    return join(home, "factory", "lean", "shadow", `${projectId}-${repositoryKey}.json`);
  }
  async function read(path: string): Promise<FactoryShadowObservation[] | null> {
    try {
      return storedObservations.parse(JSON.parse(await readFile(path, "utf8")));
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
      logger.warn("Factory shadow observations could not be read");
      return null;
    }
  }
  return {
    async list(projectId: string, repository: string) {
      return (await read(file(projectId, repository))) ?? [];
    },
    writer(
      projectId: string,
      repository: string,
      isCurrent: (mode: ShadowMode) => Promise<boolean>,
    ): ObserveShadow {
      const path = file(projectId, repository);
      return async (mode, observations) => {
        if (!observations.length) return;
        const tail = (tails.get(path) ?? Promise.resolve())
          .then(async () => {
            const existing = await read(path);
            // Preserve an unreadable file for inspection and recovery.
            if (existing === null) return;
            const known = new Set(existing.map(identity));
            const fresh: FactoryShadowObservation[] = [];
            const observedAt = now().toISOString();
            for (const draft of observations.slice(0, maxEntries)) {
              const entry = FactoryShadowObservationSchema.parse({ ...draft, mode, observedAt });
              const key = identity(entry);
              if (known.has(key)) continue;
              known.add(key);
              fresh.push(entry);
            }
            if (fresh.length && (await isCurrent(mode))) {
              return writeJsonFileAtomic(path, [...fresh, ...existing].slice(0, maxEntries));
            }
            return undefined;
          })
          .catch(() => {
            logger.warn("Factory shadow observations could not be recorded");
          });
        tails.set(path, tail);
        try {
          await tail;
        } finally {
          if (tails.get(path) === tail) tails.delete(path);
        }
      };
    },
  };
}

function exactPull(facts: GitHubFacts, issue: number): PullFacts | undefined {
  const branch = projectFactoryClaimBranch(issue);
  const exact = facts.pulls.filter((pull) => pull.sameRepo && pull.branch === branch);
  return exact.length === 1 ? exact[0] : undefined;
}

export function dryRunDiscoveries(
  facts: GitHubFacts,
  discovered: readonly number[],
  tracked: readonly number[],
): Observation[] {
  const admitted = new Set(discovered);
  const wasTracked = new Set(tracked);
  return facts.issues
    .filter(({ number, trust }) => trust.trusted && admitted.has(number))
    .map(({ number }) => ({
      issue: number,
      head: exactPull(facts, number)?.head ?? null,
      decision: "discovered",
      reason: wasTracked.has(number) ? "tracked" : "ready",
      decidedAt: null,
    }));
}

function hasLocalRole(ledger: IssueLedger, issue: number, id: string, role: RunnerRole): boolean {
  const runner = ledger.runners[id];
  return runner?.role === role && runner.serverId === null && runner.issue === issue;
}

export function rehearsalDecisions(
  issue: number,
  facts: GitHubFacts,
  ledger: IssueLedger,
): Observation[] {
  const entry = facts.issues.find(({ number }) => number === issue);
  const pull = exactPull(facts, issue);
  if (!entry?.trust.trusted || !pull || !entry.plan?.revision) return [];
  const head = pull.head;
  const verdict = ledger.localVerdicts?.[issue];
  if (
    verdict?.source !== "local-runner" ||
    verdict.sha !== head ||
    !hasLocalRole(ledger, issue, verdict.reviewer.agentId, "reviewer")
  )
    return [];
  const observations: Observation[] = [
    {
      issue,
      head,
      decision: "review",
      reason: verdict.approved ? "approved" : "changes-requested",
      decidedAt: null,
    },
  ];
  if (!verdict.approved) return observations;
  const acceptance = ledger.acceptances[issue]?.findLast((item) => item.sha === head);
  if (
    acceptance?.source !== "local-session" ||
    acceptance.planRevision !== entry.plan.revision ||
    !hasLocalRole(ledger, issue, acceptance.session, "foreman-op")
  )
    return observations;
  observations.push({
    issue,
    head,
    decision: "acceptance",
    reason: acceptance.outcome,
    decidedAt: acceptance.at,
  });
  if (acceptance.outcome === "accepted") {
    observations.push({
      issue,
      head,
      decision: "merge-held",
      reason: "rehearsal-policy",
      decidedAt: null,
    });
  }
  return observations;
}
