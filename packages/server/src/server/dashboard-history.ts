import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Logger } from "pino";
import { z } from "zod";
import { DashboardSampleSchema, type DashboardSample } from "@getpaseo/protocol/messages";
import { writeJsonFileAtomic } from "./atomic-file.js";
import { collectDashboardSources, readNamedDashboardSources } from "./dashboard-sources.js";
import {
  dashboardScopedHistoryAvailable,
  writeDashboardScopeHistory,
  type DashboardScopedObservation,
} from "./dashboard-scope-history.js";

const HOUR = 3_600_000;
const historyFile = (home: string) => path.join(home, "dashboard", "hourly.json");
const historySchema = z.array(DashboardSampleSchema);
async function readHistoryFile(home: string, signal?: AbortSignal): Promise<Buffer> {
  try {
    return await readFile(historyFile(home), { signal });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return Buffer.from("[]");
    throw error;
  }
}

export async function readDashboardHistory(home: string): Promise<DashboardSample[]> {
  const raw = await readHistoryFile(home);
  return historySchema.parse(JSON.parse(raw.toString("utf8")));
}

function parseHistoryForCollection(raw: Buffer) {
  let data: unknown;
  try {
    data = JSON.parse(raw.toString("utf8"));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { samples: [], corrupt: true };
  }
  if (!Array.isArray(data)) return { samples: [], corrupt: true };
  const samples: DashboardSample[] = [];
  for (const row of data) {
    const result = DashboardSampleSchema.safeParse(row);
    if (result.success) samples.push(result.data);
  }
  return { samples, corrupt: samples.length !== data.length };
}

type UsageValues = Record<string, number>;

function addUsage(values: UsageValues, usage: UsageValues | undefined): void {
  if (!usage) return;
  if (usage.inputTokens !== undefined || usage.outputTokens !== undefined) {
    values.tokens = (values.tokens ?? 0) + (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
    values.reporting = (values.reporting ?? 0) + 1;
  }
  const cost = usage.totalCostUsd ?? usage.estimatedCostUsd;
  if (cost !== undefined) values.apiUsd = (values.apiUsd ?? 0) + cost;
}

export function summarizeDashboard(
  projects: readonly { archivedAt: string | null }[],
  workspaces: readonly { archivedAt: string | null }[],
  agents: readonly { lastUsage?: Record<string, number> }[],
): Record<string, number> {
  const values: Record<string, number> = {
    projects: projects.filter((project) => !project.archivedAt).length,
    workspaces: workspaces.filter((workspace) => !workspace.archivedAt).length,
    reporting: 0,
  };
  for (const agent of agents) addUsage(values, agent.lastUsage);
  return values;
}

interface ScopeWorkspaceRecord {
  workspaceId: string;
  archivedAt: string | null;
}

interface ScopeThreadRecord {
  id: string;
  workspaceId?: string;
  archivedAt?: string | null;
  lastUsage?: UsageValues;
}

export function* summarizeDashboardScopes(
  workspaces: readonly ScopeWorkspaceRecord[],
  threads: readonly ScopeThreadRecord[],
): Iterable<DashboardScopedObservation> {
  const workspaceValues = new Map<string, UsageValues>();
  for (const workspace of workspaces) {
    if (!workspace.archivedAt)
      workspaceValues.set(workspace.workspaceId, { threads: 0, reporting: 0 });
  }
  for (const thread of threads) {
    if (thread.archivedAt) continue;
    const values = { threads: 1, reporting: 0 };
    addUsage(values, thread.lastUsage);
    const workspace = thread.workspaceId ? workspaceValues.get(thread.workspaceId) : undefined;
    if (workspace) {
      workspace.threads += 1;
      addUsage(workspace, thread.lastUsage);
    }
    yield { scope: { kind: "thread", id: thread.id }, values };
  }
  for (const [id, values] of workspaceValues) {
    yield { scope: { kind: "workspace", id }, values };
  }
}

interface DashboardObservation {
  values: UsageValues;
  scopes?: Iterable<DashboardScopedObservation>;
}

export function createDashboardCollector(
  home: string,
  collect: (
    signal: AbortSignal,
    at: number,
    lastRecordedAt?: string,
  ) => Promise<DashboardObservation>,
  logger: Logger,
  collectSources = collectDashboardSources,
) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let running: Promise<void> | undefined;
  let controller: AbortController | undefined;
  async function record(signal: AbortSignal) {
    const raw = await readHistoryFile(home, signal);
    const { samples, corrupt } = parseHistoryForCollection(raw);
    const now = Date.now();
    // Restarts in the same bucket preserve its existing observation.
    const hour = Math.floor(now / HOUR);
    const recorded = samples.some((sample) => Math.floor(Date.parse(sample.at) / HOUR) === hour);
    if (recorded && !corrupt) return;
    const history = samples.filter((sample) => Date.parse(sample.at) > now - 90 * 24 * HOUR);
    let observation: DashboardObservation | undefined;
    if (!recorded) {
      signal.throwIfAborted();
      observation = await collect(signal, now, history.at(-1)?.at);
      const { values } = observation;
      signal.throwIfAborted();
      const unavailable = await collectSources(home, new Date(now), values, signal);
      const namedSources = await readNamedDashboardSources(home, signal);
      history.push({
        at: new Date(now).toISOString(),
        values,
        unavailable,
        ...(namedSources ? { namedSources } : {}),
      });
    }
    signal.throwIfAborted();
    const file = historyFile(home);
    if (corrupt) {
      // Preserve the original before replacing it, including rows we could not decode.
      const backup = `${file}.corrupt-${randomUUID()}`;
      await writeFile(backup, raw, { flag: "wx", mode: 0o600 });
      logger.warn({ backup }, "Preserved damaged dashboard history");
    }
    signal.throwIfAborted();
    await writeJsonFileAtomic(file, history);
    if (dashboardScopedHistoryAvailable && observation?.scopes) {
      try {
        await writeDashboardScopeHistory(home, now, observation.scopes, signal);
      } catch (err) {
        if (!signal.aborted) logger.warn({ err }, "Scoped dashboard collection failed");
      }
    }
  }
  function tick(signal: AbortSignal) {
    running ??= record(signal)
      .catch((err: unknown) => {
        if (!signal.aborted) logger.warn({ err }, "Dashboard collection failed");
      })
      .finally(() => {
        running = undefined;
      });
  }
  return {
    start() {
      if (timer || running) return;
      controller = new AbortController();
      tick(controller.signal);
      timer = setInterval(tick, HOUR, controller.signal);
      timer.unref();
    },
    async stop() {
      clearInterval(timer);
      timer = undefined;
      controller?.abort();
      await running;
    },
  };
}
