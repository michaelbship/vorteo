import { MIGRATED_FROM_DEV_LABEL } from "@getpaseo/protocol/agent-labels";
import { BUILTIN_PROVIDER_IDS } from "@getpaseo/protocol/provider-manifest";
import type { StoredSchedule } from "@getpaseo/protocol/schedule/types";
import type { StoredAgentRecord } from "../agent/agent-storage.js";
import { LEVEL_ID, MODEL_ID } from "../agent/providers/session-file-settings.js";
import type { PersistedProjectRecord, PersistedWorkspaceRecord } from "../workspace-registry.js";

const UUID_SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_GENERIC_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
// eslint-disable-next-line no-control-regex -- intentionally stripping ASCII control characters
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/g;
const MAX_TITLE_LENGTH = 200;
const MAX_DISPLAY_NAME_LENGTH = 200;
const MAX_PREVIOUS_KEYS = 32;
const MIGRATED_SCHEDULE_PREFIX = "[Migrated from Dev] ";

export function isAllowedBuiltinProvider(provider: string): boolean {
  return BUILTIN_PROVIDER_IDS.includes(provider);
}

/**
 * Returns the provider's strictest approval mode that asks before running commands or writing
 * files, enforced Host-side on first continuation of a conversation migrated from the legacy Dev
 * container (Round 6 #2). The owner can change the mode afterwards like on any thread.
 *
 * - Claude (`claude` / `claude-account-*`): `"default"` ("Always Ask")
 * - Codex (`codex` / `codex-account-*`): `"read-only"` (`approvalPolicy: "on-request"`, `sandbox: "read-only"`, `approvalsReviewer: "user"`)
 * - Copilot (`copilot`): `"https://agentclientprotocol.com/protocol/session-modes#plan"` (Plan mode)
 * - OpenCode (`opencode`): `"plan"` (Read-only planning mode)
 * - OMP (`omp`): `"ask"` ("Always Ask")
 * - Pi (`pi`): no modes (`undefined`)
 */
export function strictestApprovalModeForProvider(
  provider: string,
  providerFamily?: string | null,
): string | undefined {
  const family = providerFamily ?? provider;
  if (family === "claude" || provider === "claude" || provider.startsWith("claude-account-")) {
    return "default";
  }
  if (family === "codex" || provider === "codex" || provider.startsWith("codex-account-")) {
    return "read-only";
  }
  if (family === "copilot" || provider === "copilot") {
    return "https://agentclientprotocol.com/protocol/session-modes#plan";
  }
  if (family === "opencode" || provider === "opencode") {
    return "plan";
  }
  if (family === "omp" || provider === "omp") {
    return "ask";
  }
  return undefined;
}

/**
 * Validates `persistence.sessionId` per provider using the same strict ID patterns enforced by
 * `claude/session-carry.ts` and `codex-rollout-settings.ts`, preventing path traversal or
 * malformed identifiers from reaching `claudeTranscriptPath`, rewind files, or writer locks.
 */
export function isValidImportedSessionId(
  provider: string,
  sessionId: unknown,
): sessionId is string {
  if (typeof sessionId !== "string" || sessionId.length === 0) return false;
  if (provider === "claude" || provider.startsWith("claude-account-")) {
    return UUID_SESSION_ID_RE.test(sessionId);
  }
  if (provider === "codex" || provider.startsWith("codex-account-")) {
    return UUID_SESSION_ID_RE.test(sessionId);
  }
  return SAFE_GENERIC_SESSION_ID_RE.test(sessionId);
}

export function isValidIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && ISO_DATE_RE.test(value) && !Number.isNaN(Date.parse(value));
}

export function sanitizeImportedText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(CONTROL_CHARS_RE, " ").trim();
  if (cleaned.length === 0) return undefined;
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

export function sanitizeImportedModelId(value: unknown): string | undefined {
  return typeof value === "string" && MODEL_ID.test(value) ? value : undefined;
}

export function sanitizeImportedThinkingOptionId(value: unknown): string | undefined {
  return typeof value === "string" && LEVEL_ID.test(value) ? value : undefined;
}

export function formatMigratedScheduleName(rawName: string | null | undefined): string {
  const cleaned = sanitizeImportedText(rawName ?? undefined, MAX_TITLE_LENGTH);
  if (!cleaned) return `${MIGRATED_SCHEDULE_PREFIX}Schedule`;
  if (cleaned.startsWith(MIGRATED_SCHEDULE_PREFIX)) return cleaned;
  const maxBody = Math.max(1, MAX_TITLE_LENGTH - MIGRATED_SCHEDULE_PREFIX.length);
  return `${MIGRATED_SCHEDULE_PREFIX}${cleaned.slice(0, maxBody)}`;
}

export interface SanitizedAgentResult {
  record: Record<string, unknown>;
  persistenceDroppedReason?: string;
}

/**
 * Strict allowlist sanitizer for Dev-imported agent records, enforced identically at both
 * staging time and Host startup apply time (B1 + Round 6 #1, #3, #4).
 *
 * Keeps only identity, verified provider, validated cwd/workspaceId, ISO timestamps, capped title,
 * optional validated model / thinkingOptionId, and verified persistence (only when `allowPersistence`
 * is true and `sessionId` passes per-provider validation). Forces `lastStatus: "closed"` and
 * `resumeOnStartup: false`, and explicitly drops every execution/access/lifecycle field.
 */
function sanitizeAgentPersistence(input: {
  provider: string;
  rawSessionId: unknown;
  remappedCwd?: string;
  allowPersistence?: boolean;
}): {
  persistence?: { provider: string; sessionId: string; metadata?: { cwd: string } };
  droppedReason?: string;
} {
  if (typeof input.rawSessionId !== "string" || input.rawSessionId.trim().length === 0) {
    return {};
  }
  if (!isValidImportedSessionId(input.provider, input.rawSessionId)) {
    return { droppedReason: "invalid sessionId format" };
  }
  if (input.allowPersistence === false) {
    return { droppedReason: "referenced transcript not copied" };
  }
  return {
    persistence: {
      provider: input.provider,
      sessionId: input.rawSessionId,
      ...(input.remappedCwd ? { metadata: { cwd: input.remappedCwd } } : {}),
    },
  };
}

export function sanitizeImportedAgentRecord(input: {
  parsed: StoredAgentRecord;
  cwd: string;
  provider: string;
  workspaceId?: string;
  remappedCwd?: string;
  /** True only when the referenced transcript was copied in this migration or prior manifest. */
  allowPersistence?: boolean;
}): SanitizedAgentResult {
  const { parsed } = input;
  const safeConfig: Record<string, unknown> = {};
  const model = sanitizeImportedModelId(parsed.config?.model);
  if (model !== undefined) safeConfig.model = model;
  const thinkingOptionId = sanitizeImportedThinkingOptionId(parsed.config?.thinkingOptionId);
  if (thinkingOptionId !== undefined) safeConfig.thinkingOptionId = thinkingOptionId;

  const fallbackNow = new Date().toISOString();
  const createdAt = isValidIsoTimestamp(parsed.createdAt) ? parsed.createdAt : fallbackNow;
  const updatedAt = isValidIsoTimestamp(parsed.updatedAt) ? parsed.updatedAt : createdAt;
  const lastActivityAt = isValidIsoTimestamp(parsed.lastActivityAt)
    ? parsed.lastActivityAt
    : undefined;
  const lastUserMessageAt = isValidIsoTimestamp(parsed.lastUserMessageAt)
    ? parsed.lastUserMessageAt
    : undefined;
  const archivedAt = isValidIsoTimestamp(parsed.archivedAt) ? parsed.archivedAt : undefined;
  const title = sanitizeImportedText(parsed.title, MAX_TITLE_LENGTH);
  const { persistence: safePersistence, droppedReason: persistenceDroppedReason } =
    sanitizeAgentPersistence({
      provider: input.provider,
      rawSessionId: parsed.persistence?.sessionId,
      remappedCwd: input.remappedCwd,
      allowPersistence: input.allowPersistence,
    });

  return {
    record: {
      id: parsed.id,
      provider: input.provider,
      cwd: input.cwd,
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      createdAt,
      updatedAt,
      ...(lastActivityAt !== undefined ? { lastActivityAt } : {}),
      ...(lastUserMessageAt !== undefined ? { lastUserMessageAt } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(archivedAt !== undefined ? { archivedAt } : {}),
      labels: { [MIGRATED_FROM_DEV_LABEL]: "true" },
      lastStatus: "closed" as const,
      resumeOnStartup: false,
      ...(Object.keys(safeConfig).length > 0 ? { config: safeConfig } : {}),
      ...(safePersistence ? { persistence: safePersistence } : {}),
    },
    ...(persistenceDroppedReason ? { persistenceDroppedReason } : {}),
  };
}

/**
 * Strict allowlist sanitizer for Dev-imported schedule records, enforced identically at both
 * staging time and Host startup apply time (Required #1 + Round 6 #4, #9).
 *
 * Keeps only safe schedule definition fields, marks the schedule name with `[Migrated from Dev] `,
 * forces `status: "paused"`, `nextRunAt: null`, `lastRunAt: null`, deterministic `pausedAt`,
 * and `runs: []`, and drops `runs`, `governorPreparation`, `quotaState`, `configurationRevision`,
 * and unsafe `new-agent` config fields.
 */
export function sanitizeImportedScheduleRecord(input: {
  parsed: StoredSchedule;
  validatedCwd?: string;
  mappedProvider?: string;
}): StoredSchedule {
  const { parsed } = input;
  const fallbackNow = new Date().toISOString();
  const createdAt = isValidIsoTimestamp(parsed.createdAt) ? parsed.createdAt : fallbackNow;
  const updatedAt = isValidIsoTimestamp(parsed.updatedAt) ? parsed.updatedAt : createdAt;
  const pausedAt = isValidIsoTimestamp(parsed.pausedAt) ? parsed.pausedAt : updatedAt;
  const expiresAt = isValidIsoTimestamp(parsed.expiresAt) ? parsed.expiresAt : null;

  const safeCadence =
    parsed.cadence.type === "every"
      ? { type: "every" as const, everyMs: parsed.cadence.everyMs }
      : {
          type: "cron" as const,
          expression: parsed.cadence.expression,
          ...(parsed.cadence.timezone ? { timezone: parsed.cadence.timezone } : {}),
        };

  let safeTarget: StoredSchedule["target"];
  if (parsed.target.type === "agent") {
    safeTarget = { type: "agent", agentId: parsed.target.agentId };
  } else {
    const model = sanitizeImportedModelId(parsed.target.config.model);
    const thinkingOptionId = sanitizeImportedThinkingOptionId(
      parsed.target.config.thinkingOptionId,
    );
    const targetTitle = sanitizeImportedText(parsed.target.config.title, MAX_TITLE_LENGTH);
    safeTarget = {
      type: "new-agent",
      config: {
        provider: input.mappedProvider ?? parsed.target.config.provider,
        cwd: input.validatedCwd ?? parsed.target.config.cwd,
        ...(model ? { model } : {}),
        ...(thinkingOptionId ? { thinkingOptionId } : {}),
        ...(parsed.target.config.isolation ? { isolation: parsed.target.config.isolation } : {}),
        ...(targetTitle !== undefined ? { title: targetTitle } : {}),
      },
    };
  }

  return {
    id: parsed.id,
    name: formatMigratedScheduleName(parsed.name),
    prompt: parsed.prompt,
    cadence: safeCadence,
    target: safeTarget,
    status: "paused",
    createdAt,
    updatedAt,
    nextRunAt: null,
    lastRunAt: null,
    pausedAt,
    expiresAt,
    maxRuns: parsed.maxRuns,
    runs: [],
  };
}

/**
 * Pure allowlist sanitizer for Dev-imported project records, enforced at both stage and apply
 * (Round 6 #5). Never spreads `...candidate`, so future schema fields cannot flow through.
 * Explicitly drops `projectKeyPinned`, `factoryInstallation`, `systemProject`, and `customIconRevision`.
 */
export function sanitizeImportedProjectRecord(input: {
  parsed: PersistedProjectRecord;
  rootPath: string;
  projectKey: string | null;
  previousProjectKeys?: readonly string[];
}): PersistedProjectRecord {
  const { parsed } = input;
  const fallbackNow = new Date().toISOString();
  const createdAt = isValidIsoTimestamp(parsed.createdAt) ? parsed.createdAt : fallbackNow;
  const updatedAt = isValidIsoTimestamp(parsed.updatedAt) ? parsed.updatedAt : createdAt;
  const archivedAt = isValidIsoTimestamp(parsed.archivedAt) ? parsed.archivedAt : null;
  const displayName =
    sanitizeImportedText(parsed.displayName, MAX_DISPLAY_NAME_LENGTH) ?? "Imported Project";
  const customName = sanitizeImportedText(parsed.customName, MAX_DISPLAY_NAME_LENGTH) ?? null;
  const prevKeys = (input.previousProjectKeys ?? parsed.previousProjectKeys ?? [])
    .filter((k): k is string => typeof k === "string" && k.trim().length > 0 && k.length <= 512)
    .slice(0, MAX_PREVIOUS_KEYS);

  return {
    projectId: parsed.projectId,
    rootPath: input.rootPath,
    kind: parsed.kind,
    displayName,
    projectKey: input.projectKey,
    ...(prevKeys.length > 0 ? { previousProjectKeys: prevKeys } : {}),
    customName,
    customIconRevision: null,
    createdAt,
    updatedAt,
    archivedAt,
  };
}

/**
 * Pure allowlist sanitizer for Dev-imported workspace records, enforced at both stage and apply
 * (Round 6 #5). Never spreads `...candidate`, so future schema fields cannot flow through.
 * Explicitly drops `factoryMembership`, `systemMembership`, `protected`, `standing`,
 * `untrustedSource`, `labels`, `branch`, `baseBranch`, `pinnedAt`, `autoArchivedChangeRequestUrl`,
 * and `background`, and forces `isPaseoOwnedWorktree: false` and `background: false`.
 */
export function sanitizeImportedWorkspaceRecord(input: {
  parsed: PersistedWorkspaceRecord;
  projectId: string;
  cwd: string;
  worktreeRoot: string | null;
  mainRepoRoot: string | null;
  projectMembership: PersistedWorkspaceRecord["projectMembership"];
}): PersistedWorkspaceRecord {
  const { parsed } = input;
  const fallbackNow = new Date().toISOString();
  const createdAt = isValidIsoTimestamp(parsed.createdAt) ? parsed.createdAt : fallbackNow;
  const updatedAt = isValidIsoTimestamp(parsed.updatedAt) ? parsed.updatedAt : createdAt;
  const archivedAt = isValidIsoTimestamp(parsed.archivedAt) ? parsed.archivedAt : null;
  const displayName =
    sanitizeImportedText(parsed.displayName, MAX_DISPLAY_NAME_LENGTH) ?? "Imported Workspace";
  const title = sanitizeImportedText(parsed.title, MAX_TITLE_LENGTH) ?? null;
  const safeMembership =
    input.projectMembership &&
    typeof input.projectMembership.key === "string" &&
    input.projectMembership.key.trim().length > 0
      ? {
          key: input.projectMembership.key,
          name:
            sanitizeImportedText(input.projectMembership.name, MAX_DISPLAY_NAME_LENGTH) ??
            displayName,
        }
      : null;

  return {
    workspaceId: parsed.workspaceId,
    projectId: input.projectId,
    projectMembership: safeMembership,
    cwd: input.cwd,
    kind: parsed.kind,
    displayName,
    title,
    branch: null,
    baseBranch: null,
    worktreeRoot: input.worktreeRoot,
    mainRepoRoot: input.mainRepoRoot,
    isPaseoOwnedWorktree: false,
    createdAt,
    updatedAt,
    archivedAt,
    autoArchivedChangeRequestUrl: null,
    pinnedAt: null,
    background: false,
  };
}
