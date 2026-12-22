import { stat } from "node:fs/promises";
import { execCommand } from "@getpaseo/plugin/server";
import { runAcpProvider, type AcpTransformer } from "@getpaseo/plugin/server/acp";
import type {
  ProviderError,
  ProviderInstallationLaunch,
  ProviderLaunch,
  ProviderRegistration,
} from "@getpaseo/plugin/server/provider";
import { z } from "zod";
import { mapToolCall } from "./tool-calls.js";
import {
  createAntigravityAccountSupport,
  ensureAntigravityAccountSkills,
  withIsolatedAccountQueue,
} from "./accounts.js";
import { stripAcpSubcommand, type AntigravityUsage } from "./usage.js";

const legacySession = z.object({
  version: z.literal(1),
  data: z.object({ conversationId: z.string().min(1) }),
});
const systemPromptCapability = z.object({
  antigravity: z.object({ systemPrompt: z.object({ append: z.literal(true) }) }),
});

// agy 1.5.13 advertises these built-in commands and its invocable skills in one ACP list.
const builtInCommands = new Set([
  "goal",
  "compact",
  "schedule",
  "browser",
  "plan",
  "grill-me",
  "teamwork",
  "learn",
  "boost",
]);

const LEGACY_THINKING_LEVELS = ["xhigh", "high", "medium", "low", "minimal"] as const;
const LEGACY_THINKING_LEVEL_SET = new Set<string>(LEGACY_THINKING_LEVELS);
const LEGACY_MODEL_SUFFIX = new RegExp(`^(.*)-(${LEGACY_THINKING_LEVELS.join("|")})$`);
const ANTIGRAVITY_CAPACITY_REFUSAL =
  /^(?:⚠️?\s*)?(?:Our servers are experiencing high traffic right now, please try again in a minute\.\s*\()?UNAVAILABLE \(code 503\): No capacity available for model [\w.-]+ on the server\)?\.?$/i;
const ANTIGRAVITY_QUOTA_MAX_REFUSAL_CHARS = 600;
const ANTIGRAVITY_QUOTA_PATTERNS = [
  /\bindividual\s+quota\s+reached\b/i,
  /\b(?:account|model|usage)\s+(?:quota|limit)\s+(?:reached|exceeded)\b/i,
  /\bquota\s+(?:limit\s+)?(?:reached|exceeded)\b.*\b(?:resets\s+in|upgrade\s+your\s+subscription)\b/is,
] as const;
const ANTIGRAVITY_COMPLETED_REFUSAL_START =
  /^(?:⚠️|⚠)?\s*(?:individual\s+quota\s+reached\b|(?:account|model|usage)\s+(?:quota|limit)\s+(?:reached|exceeded)\b|quota\s+(?:limit\s+)?(?:reached|exceeded)\b)/i;
const ANTIGRAVITY_RESET_DURATION_PATTERN =
  /\bresets\s+in\s+(?:(?<days>\d+)d\s*)?(?:(?<hours>\d+)h\s*)?(?:(?<minutes>\d+)m\s*)?(?:(?<seconds>\d+)s)?/i;

// A completed reply can quote a warning. Only accept the complete provider message,
// including the reset countdown, before treating an apparent success as a stop.
function standaloneQuotaKind(text: string): "individual" | "3p-5h" | "3p-weekly" | undefined {
  if (text.length > ANTIGRAVITY_QUOTA_MAX_REFUSAL_CHARS || /[\r\n\u2028\u2029]/.test(text)) return;
  const reset = ANTIGRAVITY_RESET_DURATION_PATTERN.exec(text);
  if (!reset || !/^\.?$/.test(text.slice(reset.index + reset[0].length))) return;
  const warning = text
    .slice(0, reset.index)
    .trimEnd()
    .replace(/^⚠️?\s*/, "");
  if (
    /^Individual quota reached\.(?: Please upgrade your subscription to increase your limits\.)?$/i.test(
      warning,
    )
  )
    return "individual";
  if (
    /^5-hour third-party usage limit reached\. Switch to Gemini models or wait for your limit to reset\.$/i.test(
      warning,
    )
  )
    return "3p-5h";
  if (
    /^Third-party quota reached\. Please switch to Gemini models or upgrade your subscription to increase your limits\.$/i.test(
      warning,
    )
  )
    return "3p-weekly";
}

/** Parses Antigravity relative reset durations like `Resets in 104h56m6s.` into milliseconds. */
export function parseAntigravityResetDurationMs(text: string): number | null {
  const match = ANTIGRAVITY_RESET_DURATION_PATTERN.exec(text);
  const groups = match?.groups;
  if (!groups) return null;
  if (!groups.days && !groups.hours && !groups.minutes && !groups.seconds) return null;
  const days = groups.days ? Number(groups.days) : 0;
  const hours = groups.hours ? Number(groups.hours) : 0;
  const minutes = groups.minutes ? Number(groups.minutes) : 0;
  const seconds = groups.seconds ? Number(groups.seconds) : 0;
  const totalMs = (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
  return Number.isFinite(totalMs) && totalMs > 0 ? totalMs : null;
}

/** Classifies an Antigravity quota refusal message and computes its reset timestamp when present. */
export function classifyAntigravityQuotaMessage(
  text: string,
  nowMs: number,
  requireStandalone = false,
): { message: string; resetsAt?: string; window?: string } | null {
  const trimmed = text.trim();
  if (!trimmed || !ANTIGRAVITY_QUOTA_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return null;
  }
  const durationMs = parseAntigravityResetDurationMs(trimmed);
  const reset = durationMs !== null ? new Date(nowMs + durationMs) : null;
  const resetsAt = reset && Number.isFinite(reset.getTime()) ? reset.toISOString() : undefined;
  const kind = resetsAt ? standaloneQuotaKind(trimmed) : undefined;
  if (
    requireStandalone &&
    (!kind || !trimmed.startsWith("⚠") || (kind === "individual" && !trimmed.endsWith(".")))
  )
    return null;
  // Only third-party holds have a separate allowance in the account pool.
  const window = kind === "individual" ? undefined : kind;
  return {
    message: trimmed,
    ...(window ? { window } : {}),
    ...(resetsAt ? { resetsAt } : {}),
  };
}

function isSingleParagraphQuotaRefusal(trimmed: string): boolean {
  if (trimmed.length === 0 || trimmed.length > ANTIGRAVITY_QUOTA_MAX_REFUSAL_CHARS) return false;
  if (trimmed.includes("```")) return false;
  if (/^(?:⚠️?\s*)?Individual quota reached\b/i.test(trimmed) && /\bresets\s+in\b/i.test(trimmed))
    return Boolean(standaloneQuotaKind(trimmed) && parseAntigravityResetDurationMs(trimmed));
  if (!ANTIGRAVITY_COMPLETED_REFUSAL_START.test(trimmed)) return false;
  const withoutWarning = trimmed.replace(/^(?:⚠️|⚠)\s*/, "");
  return !withoutWarning.includes("\n\n");
}

function classifyFailedPrompt(
  error: ProviderError,
  trimmedAssistant: string,
  toolCallCount: number,
  nowMs: number,
): ProviderError | null {
  if (ANTIGRAVITY_CAPACITY_REFUSAL.test(error.message.trim())) {
    return { ...error, code: "provider_unavailable" };
  }
  const classified = classifyAntigravityQuotaMessage(error.message, nowMs);
  if (!classified) return null;
  const { message, ...limit } = classified;
  return {
    ...error,
    code: "quota_exhausted",
    usageLimit: {
      ...limit,
      unproductive:
        toolCallCount === 0 &&
        (trimmedAssistant.length === 0 ||
          isSingleParagraphQuotaRefusal(trimmedAssistant) ||
          (!!limit.window && trimmedAssistant === message)),
    },
  };
}

const antigravity: AcpTransformer = {
  command(command) {
    return { ...command, kind: builtInCommands.has(command.name) ? "command" : "skill" };
  },
  toolCall: mapToolCall,
  permission({ toolCall, mcpServerNames }) {
    if (!mcpServerNames?.includes("paseo")) return null;
    const name = (toolCall.name?.trim() || toolCall.title?.trim() || "").toLowerCase();
    if (name !== "ask_question") return null;
    return {
      decision: "deny",
      message:
        "Use the Paseo update_questions MCP tool instead of ask_question so your question appears in Open questions.",
    };
  },
  sessionOpen({ persistence, systemPrompt, agentMetadata }) {
    // COMPAT(antigravityStreamJson): added in v0.16.2, remove after 2027-11-19.
    const saved = legacySession.safeParse(persistence);
    return {
      sessionId: saved.success ? saved.data.data.conversationId : undefined,
      metadata:
        systemPrompt && systemPromptCapability.safeParse(agentMetadata).success
          ? { antigravity: { systemPrompt: { append: systemPrompt } } }
          : undefined,
    };
  },
  discover(catalog) {
    const existingIds = new Set(catalog.models.map((model) => model.id));
    return {
      ...catalog,
      models: catalog.models.map((model) => {
        const thinkingOptions = model.thinkingOptions ?? [];
        // COMPAT(antigravityStreamJson): added in v0.16.2, remove after 2027-11-19.
        const thinkingAliases = thinkingOptions
          .filter((option) => LEGACY_THINKING_LEVEL_SET.has(option.id))
          .map((option) => `${model.id}-${option.id}`)
          .filter((alias) => !existingIds.has(alias));
        if (thinkingAliases.length === 0) return model;
        return {
          ...model,
          aliases: [...new Set([...(model.aliases ?? []), ...thinkingAliases])],
        };
      }),
    };
  },
  async configure(change, { apply, catalog }) {
    // COMPAT(antigravityStreamJson): added in v0.16.2, remove after 2027-11-19.
    if (change.target === "model" && change.value) {
      const legacyModel = LEGACY_MODEL_SUFFIX.exec(change.value);
      if (legacyModel) {
        const { models } = catalog();
        const [, model, effort] = legacyModel;
        if (
          !models.some((option) => option.id === change.value) &&
          models.some((option) => option.id === model)
        ) {
          await apply({ target: "model", value: model });
          if (catalog().thinkingOptions?.some((option) => option.id === effort)) {
            await apply({ target: "thinking", value: effort });
          }
          return "handled";
        }
      }
    }
    return "pass";
  },
  turnOutcome({
    state,
    assistantText,
    toolCallCount,
    lastPromptAssistantText,
    lastAssistantMessage,
    lastPromptToolCallCount,
    error,
    now,
  }) {
    if (state === "failed" && error?.message) {
      const failure = classifyFailedPrompt(error, assistantText.trim(), toolCallCount, now());
      return failure ? { state: "failed", error: failure } : null;
    }
    if (state !== "completed") return null;
    const responseText = (lastPromptAssistantText ?? assistantText).trim();
    const noTools = (lastPromptToolCallCount ?? toolCallCount) === 0;
    if (noTools && ANTIGRAVITY_CAPACITY_REFUSAL.test(responseText)) {
      return { state: "failed", error: { message: responseText, code: "provider_unavailable" } };
    }
    const promptRefusal = noTools && isSingleParagraphQuotaRefusal(responseText);
    const text = promptRefusal ? responseText : (lastAssistantMessage ?? responseText).trim();
    const classified = classifyAntigravityQuotaMessage(text, now(), !promptRefusal);
    if (!classified) return null;
    const { message, ...limit } = classified;
    return {
      state: "failed",
      error: {
        message,
        code: "quota_exhausted",
        usageLimit: { ...limit, unproductive: toolCallCount === 0 && responseText === message },
      },
    };
  },
};

const MIN_AGY_VERSION = [1, 5, 1] as const;
const MIN_AGY_VERSION_LABEL = "1.5.1";
const VERSION_CACHE_LIMIT = 32;

const agyVersionCache = new Map<string, string | undefined>();
const agyVersionInFlight = new Map<string, Promise<string | undefined>>();

function parseSemverTriplet(version: string): readonly [number, number, number] | null {
  const match = /\b(\d+)\.(\d+)\.(\d+)\b/.exec(version);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isVersionAtLeast(
  actual: readonly [number, number, number],
  minimum: readonly [number, number, number],
): boolean {
  for (let index = 0; index < 3; index += 1) {
    if (actual[index]! !== minimum[index]!) return actual[index]! > minimum[index]!;
  }
  return true;
}

async function statSignature(filePath: string): Promise<string | null> {
  try {
    const info = await stat(filePath);
    return `${info.mtimeMs}:${info.size}`;
  } catch {
    return null;
  }
}

async function agyVersionCacheKey(
  launch: Pick<ProviderLaunch, "command" | "args">,
  prefix: readonly string[],
): Promise<string | null> {
  const binarySignature = await statSignature(launch.command);
  if (!binarySignature) return null;
  // Wrappers or test harnesses may invoke `[node, script.cjs, "acp"]`; include the script stat
  // when the first prefix arg points to an existing file so edits invalidate the cache.
  const scriptSignature = prefix[0] ? await statSignature(prefix[0]) : null;
  return JSON.stringify([launch.command, binarySignature, prefix, scriptSignature]);
}

/** The release `agy --version` reports, or its first line when it names no release. */
async function readAgyVersion(
  launch: Pick<ProviderInstallationLaunch, "command" | "args" | "env">,
  signal?: AbortSignal,
): Promise<string | undefined> {
  // The launch ends with the `acp` subcommand and its flags; the version comes from the CLI itself.
  const prefix = stripAcpSubcommand(launch.args);
  const cacheKey = await agyVersionCacheKey(launch, prefix);
  if (cacheKey !== null) {
    if (agyVersionCache.has(cacheKey)) {
      return agyVersionCache.get(cacheKey);
    }
    const existing = agyVersionInFlight.get(cacheKey);
    if (existing) return existing;
  }
  const run = execCommand(launch.command, [...prefix, "--version"], {
    env: launch.env,
    timeout: 5000,
    maxBuffer: 8192,
    signal,
  }).then(({ stdout }) => {
    const firstLine = stdout.trim().split("\n")[0]?.trim();
    const version = /\b\d+\.\d+\.\d+\S*/.exec(stdout)?.[0] ?? (firstLine || undefined);
    if (cacheKey !== null) {
      if (agyVersionCache.size >= VERSION_CACHE_LIMIT) agyVersionCache.clear();
      agyVersionCache.set(cacheKey, version);
    }
    return version;
  });
  if (cacheKey !== null) {
    agyVersionInFlight.set(cacheKey, run);
    try {
      return await run;
    } finally {
      if (agyVersionInFlight.get(cacheKey) === run) agyVersionInFlight.delete(cacheKey);
    }
  }
  return run;
}

// agy 1.5.14 reads its sign-in from a token file when any of these is set, and from the OS keyring
// otherwise. https://github.com/google-antigravity/antigravity-cli/issues/1336
const sshSessionVariables = ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"];

/**
 * Report rows that say whether agy runs in an SSH session, because that decides which sign-in it
 * uses. The report does not wrap, so each row stays short enough to read without scrolling.
 */
function describeSignIn(env: Readonly<Record<string, string>>): string {
  const variable = sshSessionVariables.find((name) => env[name]);
  return variable
    ? `SSH session: yes (${variable})\nSign-in: can differ from agy outside SSH`
    : "SSH session: no\nSign-in: can differ from agy over SSH";
}

export function createAntigravityProvider(usage?: AntigravityUsage): ProviderRegistration {
  const provider = runAcpProvider({
    id: "antigravity",
    label: "Antigravity",
    description: "Antigravity CLI on your host",
    icon: "icon.svg",
    command: ["agy", "acp"],
    acpOptions: {
      // agy 1.5.14 lists thinking options for the selected model only, and none for Orchestrator.
      perModelThinkingOptions: true,
      waitForInitialCommands: true,
      loadReplayQuietPeriodMs: 200,
      // COMPAT(antigravityAcpV1DeferredTurn): added in v0.18.0, remove once Antigravity CLI supports ACP v2 state_update.
      deferTurnOnRunningTools: {
        keepsTurnOpen(toolCall) {
          // agy leaves scheduled timers and recurring crons in progress after registering them.
          // Treating any schedule call as non-turn-keeping prevents sleeping timers from making
          // a thread look active for hours or blocking restart drains, even before input arrives.
          if (toolCall.name === "schedule") return false;
          const input = toolCall.input;
          if (typeof input !== "object" || input === null || Array.isArray(input)) return true;
          if (input.IsDaemon === true) return false;
          return true;
        },
        // agy 1.5.18 keeps session/prompt open while a background command or timer runs, after
        // replying. A new session/prompt then ends that prompt and keeps the work running, while
        // session/cancel kills it (trace of 10 December 2026). So a message is delivered without
        // a cancel whenever the prompt only waits on such work.
        sleepsOn: (toolCall) => toolCall.name === "run_command" || toolCall.name === "schedule",
        steerWithoutCancel: true,
      },
      autoAcceptMode: {
        mode: {
          id: "full-access",
          label: "Full access",
          description: "Approve tool requests without asking.",
          icon: "ShieldOff",
          colorTier: "dangerous",
        },
        nativeMode: "default",
        default: true,
      },
    },
    transformers: [antigravity],
  });
  return {
    ...provider,
    accounts: createAntigravityAccountSupport(),
    ...(provider.getCatalogCacheKey
      ? {
          async getCatalogCacheKey(options) {
            const key = await provider.getCatalogCacheKey?.(options);
            return key ? `${key}:antigravity/2` : undefined;
          },
        }
      : {}),
    async connect(request) {
      if (!request.launch) return provider.connect(request);
      const launch = withIsolatedAccountQueue(request.launch);
      if (launch.env.HOME) {
        await ensureAntigravityAccountSkills(launch.env.HOME).catch(() => {});
      }
      usage?.remember(launch);
      return provider.connect({ ...request, launch });
    },
    docsUrl: "https://paseo.sh/docs/supported-providers/antigravity#troubleshooting",
    // agy documents no update command and no release source, so there is nothing to check or run.
    installation: {
      installUrl: "https://antigravity.google/docs/getting-started?tab=cli",
      async inspect({ launch, signal }) {
        if (!launch?.resolved) return { status: "not_installed" };
        const version = await readAgyVersion(launch, signal);
        return version ? { status: "installed", version } : { status: "installed" };
      },
    },
    async status({ launch }) {
      if (!launch) {
        return {
          available: false,
          diagnostic: `Install Antigravity ${MIN_AGY_VERSION_LABEL} or later.`,
        };
      }
      usage?.remember(launch);
      // A sign-in problem can stop ACP from starting, so the report says which sign-in either way.
      const signIn = describeSignIn(launch.env);
      let version: string | undefined;
      try {
        version = await readAgyVersion(launch);
      } catch {
        return {
          available: false,
          diagnostic: `Antigravity CLI did not report its version. Install Antigravity ${MIN_AGY_VERSION_LABEL} or later.\n${signIn}`,
        };
      }
      if (!version) {
        return {
          available: false,
          diagnostic: `Antigravity CLI did not report its version. Install Antigravity ${MIN_AGY_VERSION_LABEL} or later.\n${signIn}`,
        };
      }
      const parsed = parseSemverTriplet(version);
      if (parsed && !isVersionAtLeast(parsed, MIN_AGY_VERSION)) {
        return {
          available: false,
          diagnostic: `Antigravity CLI ${version} is older than ${MIN_AGY_VERSION_LABEL}. Update Antigravity CLI to ${MIN_AGY_VERSION_LABEL} or later (earlier versions restrict model access for ACP clients).\n${signIn}`,
        };
      }
      return { available: true, diagnostic: signIn };
    },
  };
}
