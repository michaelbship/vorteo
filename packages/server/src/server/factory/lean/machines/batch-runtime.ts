import { isDeepStrictEqual } from "node:util";
import { createLeanGateBootstrap, type LeanGateBootstrapOptions } from "../gate-bootstrap.js";
import { createGateCommandRunner } from "../gate-command-runner.js";
import {
  createIssueGateReceipts,
  gatePassed,
  type GateCommandExecution,
} from "../gate-receipts.js";
import type { LeanLedger } from "../types.js";
import {
  configuredHeavyBatches,
  createMachineBatchTransport,
  type MachineBatchTransportOptions,
} from "./batch-transport.js";
import { readPinnedFactoryConfig } from "./pinned-factory-config.js";
import type { HeavyGateBatch } from "./signed-gates.js";

export interface HeavyBatchCapacity {
  /** Read availability from a trusted peer. Unknown or unavailable capacity returns false. */
  available?(machine: string): Promise<boolean>;
  /** Atomically take the machine-wide local heavy slot. Return null if unavailable. */
  tryReserveLocal(): Promise<(() => Promise<void> | void) | null>;
}

interface PassedBatch {
  head: string;
  configCommit: string;
  machine: string;
  results: readonly GateCommandExecution[];
}

interface BatchLedger extends LeanLedger {
  passedHeavyGateBatches?: Record<string, PassedBatch>;
}

export interface MachineBatchRuntimeOptions
  extends
    Omit<MachineBatchTransportOptions, "execute" | "now">,
    Pick<LeanGateBootstrapOptions, "paseoHome" | "primary" | "docker" | "gitBinary"> {
  now(): Date;
  isActive(): Promise<boolean>;
  lifetimeMs?: number;
  capacity?: HeavyBatchCapacity;
  /** Native, separately verified gate boundary and source, for installations supplying their own. */
  execution?: NonNullable<ReturnType<typeof createLeanGateBootstrap>["primaryGates"]["execution"]>;
}

const defaultLifetimeMs = 2 * 60 * 60_000;

function ledgerKey(batch: HeavyGateBatch): string {
  return `${batch.target.issue}:${batch.batchId}`;
}

/** Run pinned heavy batches locally or dispatch them to the enrolled secondary. */
export function createMachineBatchRuntime(options: MachineBatchRuntimeOptions) {
  const { here, primary, projectId, repository, state, now } = options;
  const { primaryGates } = createLeanGateBootstrap({
    ...options,
    // On the secondary, reuse only the exact-checkout source and disposable execution boundary.
    primary: here,
    holdsPrimary: options.isActive,
  });
  const localExecution = options.execution ?? primaryGates.execution;
  const execute =
    localExecution && createGateCommandRunner({ ...localExecution, primary: here, now });
  let transport: ReturnType<typeof createMachineBatchTransport> | null = null;

  async function getTransport() {
    transport ??= createMachineBatchTransport({
      ...options,
      reserveDestination: options.capacity?.tryReserveLocal,
      now: () => now().getTime(),
      async authorizeBatch(batch) {
        return (
          batch.target.primary === primary &&
          (await options.isActive()) &&
          (await options.authorizeBatch(batch))
        );
      },
      async execute(challenge, command, authorizeLaunch) {
        if (!execute || challenge.machine !== here || command.where !== "container") return null;
        // The runner uses its primary field as the local execution identity. The signed target
        // retains the real primary and is independently authenticated before every launch.
        return execute({ ...challenge.target, primary: here }, command, authorizeLaunch);
      },
    });
    const pending = transport;
    try {
      return await pending;
    } catch (error) {
      if (transport === pending) transport = null;
      throw error;
    }
  }

  async function liveInputs(issue: number, head: string) {
    const input = await options.readInputs(issue, head);
    return input?.trusted &&
      input.issue === issue &&
      input.repository === repository &&
      input.head === head &&
      input.protectedPaths.length === 0 &&
      (input.hostedChecks === "passing" || input.hostedChecks === "absent")
      ? input
      : null;
  }

  async function configured(issue: number, head: string): Promise<HeavyGateBatch[] | null> {
    const input = await liveInputs(issue, head);
    if (!input) return null;
    const { configCommit } = input;
    const raw = await readPinnedFactoryConfig(options.github, repository, configCommit);
    const recipes = configuredHeavyBatches(raw);
    return (
      recipes?.map(([batchId, { machine, commands }]) => ({
        batchId,
        target: { issue, head, configCommit, repository, primary },
        machine,
        commands,
      })) ?? null
    );
  }

  const local =
    execute &&
    createIssueGateReceipts({
      ...options,
      execute,
      async authorize(target, command) {
        const batches = await configured(target.issue, target.head);
        const current = batches?.find(
          (batch) =>
            batch.target.configCommit === target.configCommit &&
            batch.commands.some((entry) => isDeepStrictEqual(entry, command)),
        );
        const allowed = Boolean(current && (await (await getTransport()).eligible(current)));
        return {
          trusted: allowed,
          cleanProtectedPaths: allowed,
          configured: allowed,
          claudeReviewedHead: null,
        };
      },
    });

  async function passed(batch: HeavyGateBatch): Promise<boolean> {
    const ledger: BatchLedger = await state.read(projectId);
    const saved = ledger.passedHeavyGateBatches?.[ledgerKey(batch)];
    return (
      saved?.head === batch.target.head &&
      saved.configCommit === batch.target.configCommit &&
      saved.machine === batch.machine
    );
  }

  async function advance(batch: HeavyGateBatch): Promise<boolean> {
    const { capacity } = options;
    if (!capacity || !(await options.authorizeBatch(batch))) return false;
    if (await passed(batch)) return true;
    const gates = await getTransport();
    const accepted = await gates.accept(batch, (ledger: BatchLedger, results) => {
      const records = (ledger.passedHeavyGateBatches ??= {});
      records[ledgerKey(batch)] = {
        head: batch.target.head,
        configCommit: batch.target.configCommit,
        machine: batch.machine,
        results,
      };
    });
    if (accepted || (await passed(batch))) return true;
    if (!(await gates.eligible(batch)) || (await gates.pending(batch))) return false;
    if (local) {
      const existing = await local.read(batch.target, batch.commands);
      if (existing.every(gatePassed)) return true;
      const release = await capacity.tryReserveLocal();
      if (release) {
        try {
          return await local.check(batch.target, batch.commands);
        } finally {
          await release();
        }
      }
    }
    if (capacity.available && !(await capacity.available(batch.machine))) return false;
    await gates.request(batch, options.lifetimeMs ?? defaultLifetimeMs);
    return false;
  }

  const placements = new Set<number>();
  async function place(issue: number, head: string): Promise<boolean> {
    const batches = await configured(issue, head);
    if (!batches) return false;
    if (batches.length === 0) return options.isActive();
    for (const batch of batches) {
      if (!(await advance(batch))) return false;
    }
    const current = await liveInputs(issue, head);
    return current?.configCommit === batches[0]?.target.configCommit && (await options.isActive());
  }

  return {
    /** Primary hook after the normal local gates pass, before the exact-head merge. */
    async readyForAcceptance(issue: number, head: string): Promise<boolean> {
      if (here !== primary || !(await options.isActive())) return false;
      if (placements.has(issue)) return false;
      placements.add(issue);
      try {
        return await place(issue, head);
      } finally {
        placements.delete(issue);
      }
    },

    /** Secondary hook for each active issue, using the configured isolated Docker boundary. */
    async reconcileSecondary(issue: number): Promise<boolean> {
      const { capacity } = options;
      if (here === primary || !execute || !capacity || !(await options.isActive())) return false;
      if (options.requireReservation) return (await getTransport()).respond(issue);
      const release = await capacity.tryReserveLocal();
      if (!release) return false;
      try {
        return await (await getTransport()).respond(issue);
      } finally {
        await release();
      }
    },
  };
}
