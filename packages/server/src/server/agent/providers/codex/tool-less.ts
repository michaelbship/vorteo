import type { ProviderRuntimeSettings } from "@getpaseo/protocol/provider-config";

export const TOOL_LESS_CODEX_DENIAL = "This thread has no tool access. Reply in text only.";

/**
 * The oldest Codex a thread without tools starts on. The flag list below is a deny-list: a Codex
 * feature added later and missing from it would stay on, so the floor bounds the releases it
 * covers. The flags have not been checked against a real Codex release; this is the newest
 * Codex release this daemon already requires for restricted profiles.
 */
export const CODEX_TOOL_LESS_MIN_VERSION: readonly [number, number, number] = [0, 159, 2];
export const CODEX_TOOL_LESS_VERSION_REFUSAL =
  "Chat-only threads on Codex require Codex 0.159.2 or later. Update this provider.";

/**
 * Codex built-in tool, shell, plugin, browser, skill, and multi-agent feature flags disabled
 * whenever a thread runs with `toolAccess: "none"`.
 */
export const TOOL_LESS_CODEX_DISABLED_FEATURES = [
  "apps",
  "plugins",
  "plugin_sharing",
  "remote_plugin",
  "recommended_plugins",
  "tool_suggest",
  "browser_use",
  "browser_use_external",
  "browser_use_full_cdp_access",
  "in_app_browser",
  "computer_use",
  "hooks",
  "shell_snapshot",
  "goals",
  "multi_agent",
  "multi_agent_v2",
  "skill_search",
  "skill_mcp_dependency_install",
  "default_mode_request_user_input",
  "shell_tool",
  "unified_exec",
  "unified_exec_tty",
  "view_image",
  "image_generation",
  "sleep_tool",
  "browser_annotation_api",
  "external_agent_memory_import",
] as const;

/** Safe inference-only Codex config keys preserved when `toolAccess: "none"`. */
const TOOL_LESS_SAFE_CONFIG_KEYS = [
  "model_reasoning_effort",
  "model_reasoning_summary",
  "model_verbosity",
  "service_tier",
] as const;

/** CLI arguments appended to `codex app-server` for a thread with `toolAccess: "none"`. */
export function toolLessCodexArgs(): string[] {
  return [
    ...TOOL_LESS_CODEX_DISABLED_FEATURES.flatMap((feature) => ["--disable", feature]),
    "-c",
    "mcp_servers={}",
    "-c",
    "plugins={}",
    "-c",
    "allow_login_shell=false",
    "-c",
    'shell_environment_policy.inherit="none"',
    "-c",
    'shell_environment_policy.set={"PATH"="/usr/bin:/bin"}',
    "-c",
    'web_search="disabled"',
    "-c",
    "project_doc_max_bytes=0",
  ];
}

/** Thread/turn `config` payload enforced for a Codex thread with `toolAccess: "none"`. */
export function toolLessCodexConfig(
  base?: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  if (base) {
    for (const key of TOOL_LESS_SAFE_CONFIG_KEYS) {
      if (base[key] !== undefined) kept[key] = base[key];
    }
  }
  return {
    ...kept,
    features: Object.fromEntries(
      TOOL_LESS_CODEX_DISABLED_FEATURES.map((feature) => [feature, false]),
    ),
    mcp_servers: {},
    plugins: {},
    allow_login_shell: false,
    shell_environment_policy: { inherit: "none", set: { PATH: "/usr/bin:/bin" } },
    web_search: "disabled",
    project_doc_max_bytes: 0,
    approvals_reviewer: "user",
  };
}

/** A provider command that adds CLI arguments could re-enable tools, so a tool-less launch refuses it. */
export function assertToolLessCodexCommand(
  runtimeSettings: ProviderRuntimeSettings | undefined,
): void {
  const command = runtimeSettings?.command;
  const addsArguments =
    (command?.mode === "append" && (command.args?.length ?? 0) > 0) ||
    (command?.mode === "replace" && command.argv.length > 1);
  if (addsArguments) {
    throw new Error(
      "A thread without tools cannot run on a Codex provider whose command adds arguments.",
    );
  }
}
