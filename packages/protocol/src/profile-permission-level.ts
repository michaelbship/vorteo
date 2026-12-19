import type { AgentProfile, ProfileModelEntry } from "./agent-profile.js";

/**
 * One permission level for a whole profile: how freely an agent
 * may act describes its role, not its model. Each model line keeps its own effort.
 *
 * COMPAT(profilePermissionLevel): added 2026-12-19. `permissionLevel` is an optional string on
 * the wire so a Host that does not know a later word refuses the profile instead of the whole
 * list (P7). A writer that knows the field also writes every line's `modeId` to the result of
 * resolveProfileLineMode, so a reader that ignores the field launches the same modes; no
 * capability gate is needed.
 */
export const PROFILE_PERMISSION_LEVELS = ["read-only", "attended", "unattended"] as const;
export type ProfilePermissionLevel = (typeof PROFILE_PERMISSION_LEVELS)[number];
type Tier = ProfilePermissionLevel | "unresolved";

const COPILOT_AGENT = "https://agentclientprotocol.com/protocol/session-modes#agent";
const COPILOT_PLAN = "https://agentclientprotocol.com/protocol/session-modes#plan";
const COPILOT_AUTOPILOT = "https://agentclientprotocol.com/protocol/session-modes#autopilot";

/**
 * The tier of each known mode, by provider type. A copy of the daemon's access table
 * (`access-ceiling/levels.ts`, PERMISSION_MODE_TABLE) for the providers below; a server test
 * fails when the two differ.
 */
// prettier-ignore
export const PROFILE_MODE_TIERS: Readonly<Record<string, Readonly<Record<string, Tier>>>> = {
  claude: { plan: "read-only", default: "attended", acceptEdits: "attended", auto: "attended", bypassPermissions: "unattended" },
  codex: { "read-only": "read-only", auto: "attended", "auto-review": "attended", "full-access": "unattended" },
  copilot: { [COPILOT_PLAN]: "unresolved", [COPILOT_AGENT]: "unresolved", "allow-all": "unattended", [COPILOT_AUTOPILOT]: "unattended" },
  opencode: { plan: "unresolved", build: "unresolved", "full-access": "unattended" },
  omp: { ask: "attended", write: "unresolved", full: "unattended" },
};

/** The one mode Vorteo vouches for, for each provider type and level. Missing: none. */
// prettier-ignore
export const PROFILE_PERMISSION_LEVEL_MODES: Readonly<Record<string, Partial<Record<ProfilePermissionLevel, string>>>> = {
  claude: { "read-only": "plan", attended: "default", unattended: "bypassPermissions" },
  codex: { "read-only": "read-only", attended: "auto", unattended: "full-access" },
  copilot: { unattended: "allow-all" },
  opencode: { unattended: "full-access" },
  omp: { attended: "ask", unattended: "full" },
};

/**
 * What a line does when the profile's level cannot be checked for its provider (row P6): keep
 * the line's own mode, marked "Set by the provider", or refuse the line as in P5. Open with the
 * owner (build plan card 4); "keep-marked" is the recommended answer until then.
 */
export const UNVERIFIABLE_LINE_RULE: "keep-marked" | "refuse" = "keep-marked";

export function isProfilePermissionLevel(value: unknown): value is ProfilePermissionLevel {
  return (PROFILE_PERMISSION_LEVELS as readonly unknown[]).includes(value);
}

export type ProfileLineMode =
  /** P1 to P4: launch this mode (undefined: the provider's default, as a line without a mode). */
  | { kind: "mode"; modeId: string | undefined }
  /** P6: the provider decides; Vorteo cannot check this line against the level. */
  | { kind: "provider-set"; modeId: string | undefined }
  /** P5: no mode of this provider fits the level; the line cannot run. */
  | { kind: "cannot-run" }
  /** P7: this build does not know the profile's level word. */
  | { kind: "unknown-level"; level: string };

const RANK: Record<ProfilePermissionLevel, number> = {
  "read-only": 0,
  attended: 1,
  unattended: 2,
};

/**
 * The mode one model line launches with under its profile's permission level. The only copy of
 * this rule: launch, profile updates, the default-profile check and the editor all call it.
 * `offeredModeIds`, when known, is the provider's own mode list: a table mode it does not offer
 * counts as none.
 */
export function resolveProfileLineMode(
  profile: Pick<AgentProfile, "permissionLevel">,
  line: Pick<ProfileModelEntry, "modeId">,
  providerType: string,
  offeredModeIds?: readonly string[],
): ProfileLineMode {
  const level = profile.permissionLevel;
  const lineMode = line.modeId?.trim() || undefined;
  if (level === undefined) return { kind: "mode", modeId: lineMode };
  if (!isProfilePermissionLevel(level)) return { kind: "unknown-level", level };
  const tiers = PROFILE_MODE_TIERS[providerType];
  const lineTier = lineMode ? tiers?.[lineMode] : undefined;
  if (!tiers || lineTier === "unresolved" || (lineMode !== undefined && lineTier === undefined))
    return unverifiable(lineMode);
  if (lineTier !== undefined && RANK[lineTier] <= RANK[level])
    return { kind: "mode", modeId: lineMode };
  const vouched = PROFILE_PERMISSION_LEVEL_MODES[providerType]?.[level];
  if (vouched && (offeredModeIds === undefined || offeredModeIds.includes(vouched)))
    return { kind: "mode", modeId: vouched };
  return { kind: "cannot-run" };
}

function unverifiable(modeId: string | undefined): ProfileLineMode {
  return UNVERIFIABLE_LINE_RULE === "keep-marked"
    ? { kind: "provider-set", modeId }
    : { kind: "cannot-run" };
}

/**
 * The lines no mode of their provider fits at the profile's level (row P5). A profile with such a
 * line is not saved: a reader that ignores `permissionLevel` would launch its wider saved mode.
 */
export function linesThatCannotRun(
  profile: Pick<AgentProfile, "permissionLevel">,
  lines: readonly ProfileModelEntry[],
  typeOf: (provider: string) => string,
): ProfileModelEntry[] {
  return lines.filter(
    (line) => resolveProfileLineMode(profile, line, typeOf(line.provider)).kind === "cannot-run",
  );
}

/**
 * The save rule: sets the level and writes every line's `modeId` to what it launches with, so a
 * reader that ignores `permissionLevel` launches the same modes. Saves refuse a profile with a
 * line that cannot run (linesThatCannotRun), so every saved line has such a mode.
 */
export function linesForPermissionLevel(
  profile: Pick<AgentProfile, "permissionLevel">,
  lines: readonly ProfileModelEntry[],
  typeOf: (provider: string) => string,
): ProfileModelEntry[] {
  return lines.map((line) => {
    const next = structuredClone(line);
    const result = resolveProfileLineMode(profile, line, typeOf(line.provider));
    if (result.kind === "mode" && result.modeId !== undefined) next.modeId = result.modeId;
    return next;
  });
}
