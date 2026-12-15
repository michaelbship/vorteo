import type { StoredSchedule } from "@getpaseo/protocol/schedule/types";
import type { StoredAgentRecord } from "../agent/agent-storage.js";

/**
 * Strict allowlist sanitizer for Dev-imported agent records, enforced identically at both
 * staging time and Host startup apply time (B1).
 *
 * Keeps only identity, provider, validated cwd/workspaceId, timestamps, title, safe persistence
 * session reference, and optional model / thinkingOptionId. Forces `lastStatus: "closed"` and
 * `resumeOnStartup: false`, and explicitly drops every execution/access/lifecycle field:
 * modeId, mcpServers, toolPolicy, launchEnv, systemPrompt, profileLaunch, attachedNodeIds,
 * primaryNodeId, usageLimitHold, quotaReserve, queueGoalHold, goalSubmissions,
 * checklistWakeGenerations, workerGovernance, forwardedGovernance, owner, createdByAgentId,
 * internal, factory*, leadLaunches, questions, labels, runtimeInfo, features, tasks, and journal.
 */
export function sanitizeImportedAgentRecord(input: {
  parsed: StoredAgentRecord;
  cwd: string;
  provider: string;
  workspaceId?: string;
  remappedCwd?: string;
}): Record<string, unknown> {
  const { parsed } = input;
  const safeConfig: Record<string, unknown> = {};
  if (parsed.config?.model !== undefined) {
    safeConfig.model = parsed.config.model;
  }
  if (parsed.config?.thinkingOptionId !== undefined) {
    safeConfig.thinkingOptionId = parsed.config.thinkingOptionId;
  }

  const safePersistence =
    parsed.persistence &&
    typeof parsed.persistence.sessionId === "string" &&
    parsed.persistence.sessionId.trim().length > 0
      ? {
          provider: input.provider,
          sessionId: parsed.persistence.sessionId,
          ...(input.remappedCwd ? { metadata: { cwd: input.remappedCwd } } : {}),
        }
      : undefined;

  return {
    id: parsed.id,
    provider: input.provider,
    cwd: input.cwd,
    ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
    createdAt: parsed.createdAt,
    updatedAt: parsed.updatedAt,
    ...(parsed.lastActivityAt !== undefined ? { lastActivityAt: parsed.lastActivityAt } : {}),
    ...(parsed.lastUserMessageAt !== undefined
      ? { lastUserMessageAt: parsed.lastUserMessageAt }
      : {}),
    ...(parsed.title !== undefined ? { title: parsed.title } : {}),
    ...(parsed.archivedAt !== undefined ? { archivedAt: parsed.archivedAt } : {}),
    labels: {},
    lastStatus: "closed" as const,
    resumeOnStartup: false,
    ...(Object.keys(safeConfig).length > 0 ? { config: safeConfig } : {}),
    ...(safePersistence ? { persistence: safePersistence } : {}),
  };
}

/**
 * Strict allowlist sanitizer for Dev-imported schedule records, enforced identically at both
 * staging time and Host startup apply time (Required #1).
 *
 * Keeps only safe schedule definition fields, forces `status: "paused"`, `nextRunAt: null`,
 * `lastRunAt: null`, deterministic `pausedAt`, and `runs: []`, and explicitly drops `runs`,
 * `governorPreparation`, `quotaState`, `configurationRevision`, and unsafe `new-agent` config
 * fields (`modeId`, `mcpServers`, `systemPrompt`, `providerOptions`, `featureValues`,
 * `archiveOnFinish`, `quotaPolicy`).
 */
export function sanitizeImportedScheduleRecord(input: {
  parsed: StoredSchedule;
  validatedCwd?: string;
}): StoredSchedule {
  const { parsed } = input;
  const safeCadence =
    parsed.cadence.type === "every"
      ? { type: "every" as const, everyMs: parsed.cadence.everyMs }
      : {
          type: "cron" as const,
          expression: parsed.cadence.expression,
          ...(parsed.cadence.timezone ? { timezone: parsed.cadence.timezone } : {}),
        };

  const safeTarget: StoredSchedule["target"] =
    parsed.target.type === "agent"
      ? { type: "agent", agentId: parsed.target.agentId }
      : {
          type: "new-agent",
          config: {
            provider: parsed.target.config.provider,
            cwd: input.validatedCwd ?? parsed.target.config.cwd,
            ...(parsed.target.config.model ? { model: parsed.target.config.model } : {}),
            ...(parsed.target.config.thinkingOptionId
              ? { thinkingOptionId: parsed.target.config.thinkingOptionId }
              : {}),
            ...(parsed.target.config.isolation
              ? { isolation: parsed.target.config.isolation }
              : {}),
            ...(parsed.target.config.title !== undefined
              ? { title: parsed.target.config.title }
              : {}),
          },
        };

  return {
    id: parsed.id,
    name: parsed.name,
    prompt: parsed.prompt,
    cadence: safeCadence,
    target: safeTarget,
    status: "paused",
    createdAt: parsed.createdAt,
    updatedAt: parsed.updatedAt,
    nextRunAt: null,
    lastRunAt: null,
    pausedAt: parsed.pausedAt ?? parsed.updatedAt,
    expiresAt: parsed.expiresAt,
    maxRuns: parsed.maxRuns,
    runs: [],
  };
}
