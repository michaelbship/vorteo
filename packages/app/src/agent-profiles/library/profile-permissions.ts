import type { AgentProfile, ProfileModelEntry } from "@getpaseo/protocol/agent-profile";
import {
  isProfilePermissionLevel,
  linesForPermissionLevel,
  PROFILE_MODE_TIERS,
  PROFILE_PERMISSION_LEVELS,
  resolveProfileLineMode,
  type ProfilePermissionLevel,
} from "@getpaseo/protocol/profile-permission-level";

/**
 * The words for the three levels, in one place, so changing them is one edit.
 */
export const PERMISSION_LEVEL_WORDS: Readonly<Record<ProfilePermissionLevel, string>> = {
  "read-only": "Read only",
  attended: "Asks first",
  unattended: "Works without asking",
};

/** What a model line shows under the profile's level: set by its tool, or cannot run. */
export function lineSetBy(tool: string): string {
  return `Permissions set by ${tool}`;
}
export const LINE_CANNOT_RUN = "Cannot run at this level";

export type LinePermission = "level" | "provider-set" | "cannot-run";

export interface PermissionRowState {
  /** The profile's own level, or the tightest level its lines use today (a proposal). */
  level: ProfilePermissionLevel | undefined;
  /** No level is saved on the profile yet; nothing changes until the owner saves one. */
  proposed: boolean;
  /** The lines use different levels today. */
  linesDiffer: boolean;
  /** A word this build does not know is saved on the profile. */
  unknownLevel: boolean;
  lines: LinePermission[];
}

const RANK: Record<ProfilePermissionLevel, number> = { "read-only": 0, attended: 1, unattended: 2 };

function lineTier(line: ProfileModelEntry, typeOf: (provider: string) => string) {
  const tier = line.modeId ? PROFILE_MODE_TIERS[typeOf(line.provider)]?.[line.modeId] : undefined;
  return tier && tier !== "unresolved" ? tier : undefined;
}

function savedLevel(saved: string): ProfilePermissionLevel | undefined {
  return isProfilePermissionLevel(saved) ? saved : undefined;
}

export function permissionRowState(
  profile: Pick<AgentProfile, "permissionLevel">,
  lines: readonly ProfileModelEntry[],
  typeOf: (provider: string) => string,
): PermissionRowState {
  const saved = profile.permissionLevel;
  const known = lines.flatMap((line) => lineTier(line, typeOf) ?? []);
  const tightest = [...known].sort((a, b) => RANK[a] - RANK[b])[0];
  const level = saved === undefined ? tightest : savedLevel(saved);
  // Under a proposal nothing is applied yet: each line keeps its own mode (row P1).
  const judged = saved === undefined ? {} : { permissionLevel: level };
  return {
    level,
    proposed: saved === undefined,
    linesDiffer: new Set(known).size > 1,
    unknownLevel: saved !== undefined && !isProfilePermissionLevel(saved),
    lines: lines.map((line) => {
      const result = resolveProfileLineMode(judged, line, typeOf(line.provider));
      if (result.kind === "provider-set") return "provider-set";
      if (result.kind === "cannot-run") return "cannot-run";
      return "level";
    }),
  };
}

export const PERMISSION_LEVEL_CHOICES = PROFILE_PERMISSION_LEVELS.map((level) => ({
  id: level,
  value: level,
  label: PERMISSION_LEVEL_WORDS[level],
  testID: `profile-permissions-level-${level}`,
}));

/**
 * The lines a save writes. With a level, every line's mode becomes what it launches with, so an
 * older reader launches the same (the save rule). Accounts are kept as written: the daemon's
 * router decides which account serves a line, by who pays for the account it names.
 */
export function linesForSave(
  profile: Pick<AgentProfile, "permissionLevel">,
  lines: readonly ProfileModelEntry[],
  typeOf: (provider: string) => string,
): ProfileModelEntry[] {
  return profile.permissionLevel
    ? linesForPermissionLevel(profile, lines, typeOf)
    : lines.map((line) => structuredClone(line));
}
