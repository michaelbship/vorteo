import type { Options } from "@anthropic-ai/claude-agent-sdk";
import {
  contradictsStrict,
  strictRepositoryIsolation,
} from "../../../../utils/repository-isolation.js";

type ClaudeSettingSource = NonNullable<Options["settingSources"]>[number];

/**
 * Which Claude settings files a chat loads. The default keeps every source, so a project's own
 * `.claude/settings*.json`, `.mcp.json`, skills, commands, agents and CLAUDE.md apply. An
 * installation that must not let a repository steer its chats sets this to `user`.
 */
export const CLAUDE_SETTING_SOURCES_ENV = "PASEO_CLAUDE_SETTING_SOURCES";

const DEFAULT_SOURCES: readonly ClaudeSettingSource[] = ["user", "project", "local"];
const KNOWN_SOURCES = new Set<string>(DEFAULT_SOURCES);

export class InvalidClaudeSettingSourcesError extends Error {
  readonly value: string;

  constructor(value: string) {
    super(
      `${CLAUDE_SETTING_SOURCES_ENV}="${value}" is not a comma-separated list of user, project and local.`,
    );
    this.name = "InvalidClaudeSettingSourcesError";
    this.value = value;
  }
}

/**
 * Reads the switch. A malformed value refuses the launch rather than widening it. Under
 * `PASEO_REPOSITORY_ISOLATION=strict` the default is `user` and any other value refuses.
 */
export function resolveClaudeSettingSources(
  env: NodeJS.ProcessEnv = process.env,
): ClaudeSettingSource[] {
  const raw = env[CLAUDE_SETTING_SOURCES_ENV];
  const strict = strictRepositoryIsolation(env);
  if (raw === undefined) return strict ? ["user"] : [...DEFAULT_SOURCES];
  const sources = raw
    .split(",")
    .map((source) => source.trim())
    .filter((source) => source.length > 0);
  if (sources.length === 0 || sources.some((source) => !KNOWN_SOURCES.has(source))) {
    throw new InvalidClaudeSettingSourcesError(raw);
  }
  const unique = [...new Set(sources)] as ClaudeSettingSource[];
  if (strict && (unique.length !== 1 || unique[0] !== "user")) {
    contradictsStrict(CLAUDE_SETTING_SOURCES_ENV, raw, "user");
  }
  return unique;
}

/**
 * When the switch or strict isolation restricts sources, every `--setting-sources` on the final
 * command line (including one from provider `extraArgs` or an appended runtime argument, which
 * would come later and win) must stay within the allowed sources. Narrower lists, such as the
 * empty one internal reviews use, are allowed.
 */
export function assertClaudeArgvSettingSources(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env[CLAUDE_SETTING_SOURCES_ENV] === undefined && !strictRepositoryIsolation(env)) return;
  const allowed = new Set<string>(resolveClaudeSettingSources(env));
  args.forEach((arg, index) => {
    let value: string | undefined;
    if (arg.startsWith("--setting-sources=")) value = arg.slice("--setting-sources=".length);
    else if (arg === "--setting-sources") value = args[index + 1] ?? "";
    if (value === undefined) return;
    const requested = value
      .split(",")
      .map((source) => source.trim())
      .filter(Boolean);
    if (requested.some((source) => !allowed.has(source))) {
      throw new Error(
        `Claude launch refused: --setting-sources ${value} asks for more than this installation allows (${[...allowed].join(",") || "none"}).`,
      );
    }
  });
}

/** Whether this installation narrows Claude's settings below the default sources. */
export function claudeSettingSourcesRestricted(env: NodeJS.ProcessEnv = process.env): boolean {
  const sources = resolveClaudeSettingSources(env);
  return DEFAULT_SOURCES.some((source) => !sources.includes(source));
}
