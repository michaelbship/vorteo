import { type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { query, type Options, type Query, type SpawnOptions } from "@anthropic-ai/claude-agent-sdk";

import {
  createProviderEnvSpec,
  type ProviderRuntimeSettings,
} from "../../provider-launch-config.js";
import { buildSelfNodeCommand, createExternalProcessEnv } from "../../../paseo-env.js";
import { spawnProcess } from "../../../../utils/spawn.js";
import { claudeGatewayProcessEnvironment } from "./gateway-auth.js";
import { moveInlineClaudeConfigToFiles } from "./launch-config-files.js";
import { assertClaudeArgvSettingSources } from "./setting-sources.js";

// Keep the raw SDK query import in this module only. Claude process launch behavior
// must stay shared between production and tests so Windows .cmd/.bat handling cannot
// diverge from the daemon path.

export type ClaudeOptions = Options;
export type ClaudeQueryInput = Parameters<typeof query>[0] & { options: ClaudeOptions };
export type ClaudeQueryFactory = (input: ClaudeQueryInput) => Query;

export interface ClaudeQueryContext {
  runtimeSettings?: ProviderRuntimeSettings;
  launchEnv?: Record<string, string>;
  /** Daemon-owned credentials, applied after ordinary configuration and never persisted in settings. */
  authEnv?: Record<string, string>;
  /** Bound gateway credential and environment, which require the final spawn to scrub inheritance. */
  gatewayAuthEnv?: Record<string, string>;
  queryFactory?: ClaudeQueryFactory;
  /** Called with the spawned child process so the caller can tree-kill it on close. */
  onChildProcess?: (child: ChildProcess) => void;
  /** Synchronous session admission immediately before creating a native child. */
  assertCanSpawn?: () => void;
}

function isChildProcessWithStreams(child: ChildProcess): child is ChildProcessWithoutNullStreams {
  return child.stdin !== null && child.stdout !== null && child.stderr !== null;
}

function resolveClaudeSpawnCommand(
  spawnOptions: SpawnOptions,
  runtimeSettings?: ProviderRuntimeSettings,
): { command: string; args: string[] } {
  const commandConfig = runtimeSettings?.command;
  if (!commandConfig || commandConfig.mode === "default") {
    return {
      command: spawnOptions.command,
      args: [...spawnOptions.args],
    };
  }

  if (commandConfig.mode === "append") {
    return {
      command: spawnOptions.command,
      args: [...spawnOptions.args, ...(commandConfig.args ?? [])],
    };
  }

  return {
    command: commandConfig.argv[0],
    args: [...commandConfig.argv.slice(1), ...spawnOptions.args],
  };
}

/**
 * The environment the final spawn gets. The SDK, launch hooks, and self-Node fallback can all
 * supply values; a gateway account's key and address reach the process only through its
 * scrubbed environment, never through the command line or the launch files.
 */
function finalSpawnEnv(
  selfNodeEnv: Parameters<typeof claudeGatewayProcessEnvironment>[0] | undefined,
  providerEnv: Parameters<typeof claudeGatewayProcessEnvironment>[0],
  runtimeSettings: ProviderRuntimeSettings | undefined,
  gatewayAuthEnv: Record<string, string> | undefined,
) {
  return gatewayAuthEnv
    ? claudeGatewayProcessEnvironment(
        selfNodeEnv ?? providerEnv,
        runtimeSettings?.env,
        gatewayAuthEnv,
      )
    : selfNodeEnv;
}

function applyRuntimeSettingsToClaudeOptions(
  options: ClaudeOptions,
  context: ClaudeQueryContext,
): ClaudeOptions {
  const { runtimeSettings, launchEnv, authEnv, gatewayAuthEnv, onChildProcess } = context;
  return {
    ...options,
    spawnClaudeCodeProcess: (spawnOptions) => {
      const resolved = resolveClaudeSpawnCommand(spawnOptions, runtimeSettings);
      // When the SDK passes a default JS runtime ("node"/"bun"), replace it with
      // process.execPath — the actual node binary running the daemon. This avoids
      // PATH lookup failures in the managed runtime bundle.
      // When the SDK passes a native binary path (from pathToClaudeCodeExecutable)
      // or the user overrides the command via runtime settings, use that directly.
      const isDefaultRuntime = resolved.command === "node" || resolved.command === "bun";
      const providerEnvSpec = createProviderEnvSpec({
        baseEnv: spawnOptions.env,
        runtimeSettings,
        overlays: [launchEnv, gatewayAuthEnv ?? authEnv],
      });
      // Session-open hooks may explicitly supply a client identity. Keep inherited
      // SDK/parent identities cleared while honoring this launch-only contribution.
      providerEnvSpec.envOverlay.CLAUDE_CODE_ENTRYPOINT = launchEnv?.CLAUDE_CODE_ENTRYPOINT;
      const providerEnv = createExternalProcessEnv(spawnOptions.env, providerEnvSpec.envOverlay);
      context.assertCanSpawn?.();
      // Every account can read a command line, so the MCP config (with the agent-tool bearer
      // token) and the settings go to private files that live as long as this process.
      assertClaudeArgvSettingSources(resolved.args);
      const configFiles = moveInlineClaudeConfigToFiles(resolved.args);
      let child: ChildProcess;
      try {
        const selfNodeCommand = isDefaultRuntime
          ? buildSelfNodeCommand(configFiles.args, providerEnv)
          : null;
        const finalEnv = finalSpawnEnv(
          selfNodeCommand?.env,
          providerEnv,
          runtimeSettings,
          gatewayAuthEnv,
        );
        const command = selfNodeCommand?.command ?? resolved.command;
        const args = selfNodeCommand?.args ?? configFiles.args;
        child = spawnProcess(command, args, {
          cwd: spawnOptions.cwd,
          ...(finalEnv ? { env: finalEnv, envMode: "internal" as const } : providerEnvSpec),
          signal: spawnOptions.signal,
          stdio: ["pipe", "pipe", "pipe"],
          // Bypass cmd.exe on Windows. The command is always a resolved binary path, so
          // shell routing is unnecessary.
          shell: false,
        });
      } catch (error) {
        configFiles.cleanup();
        throw error;
      }
      child.once("exit", configFiles.cleanup);
      child.once("error", configFiles.cleanup);
      onChildProcess?.(child);
      if (typeof options.stderr === "function") {
        child.stderr?.on("data", (chunk: Buffer | string) => {
          options.stderr?.(chunk.toString());
        });
      }
      if (!isChildProcessWithStreams(child)) {
        throw new Error("Claude process was spawned without stdio streams");
      }
      return child;
    },
  };
}

export function claudeQuery(input: ClaudeQueryInput, context: ClaudeQueryContext = {}): Query {
  const launchQuery = context.queryFactory ?? query;
  return launchQuery({
    ...input,
    options: applyRuntimeSettingsToClaudeOptions(input.options, context),
  });
}
