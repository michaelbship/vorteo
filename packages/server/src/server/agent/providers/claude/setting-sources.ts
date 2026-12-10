import type { Options } from "@anthropic-ai/claude-agent-sdk";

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

/** Reads the switch. A malformed value refuses the launch rather than widening it. */
export function resolveClaudeSettingSources(
  env: NodeJS.ProcessEnv = process.env,
): ClaudeSettingSource[] {
  const raw = env[CLAUDE_SETTING_SOURCES_ENV];
  if (raw === undefined) return [...DEFAULT_SOURCES];
  const sources = raw
    .split(",")
    .map((source) => source.trim())
    .filter((source) => source.length > 0);
  if (sources.length === 0 || sources.some((source) => !KNOWN_SOURCES.has(source))) {
    throw new InvalidClaudeSettingSourcesError(raw);
  }
  return [...new Set(sources)] as ClaudeSettingSource[];
}
