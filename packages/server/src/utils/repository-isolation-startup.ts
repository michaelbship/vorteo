import { resolveRepositoryCommandsMode } from "./repository-commands.js";
import { strictRepositoryIsolation } from "./repository-isolation.js";

/**
 * Checked once as the daemon starts: a malformed or contradictory isolation setting stops the
 * daemon instead of running with a weaker one. Returns what is in force, for the start log.
 */
export function assertRepositoryIsolationAtStartup(env: NodeJS.ProcessEnv = process.env): {
  strict: boolean;
  repositoryCommands: string;
} {
  return {
    strict: strictRepositoryIsolation(env),
    repositoryCommands: resolveRepositoryCommandsMode(env),
  };
}
