/**
 * One setting for an installation that must not let a repository act through the daemon, such
 * as Vorteo Stable on Nixy P52. `PASEO_REPOSITORY_ISOLATION=strict` turns on, together:
 *
 * - `PASEO_REPOSITORY_COMMANDS=off`: no paseo.json command runs, and the daemon's git runs no
 *   program the repository names (hooks, filters, drivers, helpers);
 * - `PASEO_CLAUDE_SETTING_SOURCES=user`: Claude loads none of the repository's own settings;
 * - repository text in paseo.json does not reach the daemon's internal agents, which then run
 *   without tools.
 *
 * Each individual switch may be left unset (strict supplies it) or set to the strict value. Any
 * other value contradicts strict, and the daemon refuses to start. An unknown value of this
 * setting also refuses.
 */
export const REPOSITORY_ISOLATION_ENV = "PASEO_REPOSITORY_ISOLATION";

export class RepositoryIsolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RepositoryIsolationError";
  }
}

/** Whether the installation runs in strict repository isolation. */
export function strictRepositoryIsolation(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[REPOSITORY_ISOLATION_ENV];
  if (raw === undefined || raw.trim() === "" || raw.trim() === "standard") return false;
  if (raw.trim() === "strict") return true;
  throw new RepositoryIsolationError(
    `${REPOSITORY_ISOLATION_ENV}="${raw}" must be "strict" or "standard".`,
  );
}

/** Raised when an individual switch contradicts strict isolation. */
export function contradictsStrict(variable: string, value: string, required: string): never {
  throw new RepositoryIsolationError(
    `${REPOSITORY_ISOLATION_ENV}=strict requires ${variable} to be unset or "${required}", not "${value}".`,
  );
}
