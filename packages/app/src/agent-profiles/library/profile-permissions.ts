import type { AgentProfile, ProfileModelEntry } from "@getpaseo/protocol/agent-profile";
import {
  isProfilePermissionLevel,
  profileLevelLadder,
  PROFILE_PERMISSION_LEVELS,
  resolveProfileLineMode,
  type OfferedProfileMode,
  type ProfileLineMode,
  type ProfilePermissionLevel,
} from "@getpaseo/protocol/profile-permission-level";

export const PERMISSION_LEVEL_WORDS = {
  "read-only": { label: "Read only", description: "Looks and plans. Changes nothing." },
  "ask-first": { label: "Ask first", description: "Asks you before every change." },
  "accept-edits": {
    label: "Accept edits",
    description: "Edits files on its own. Asks for the rest.",
  },
  auto: { label: "Auto", description: "AI approves safe steps, stops risky ones." },
  "full-access": {
    label: "No guardrails",
    description: "Any command, any file. Nothing checks it.",
  },
} as const satisfies Readonly<
  Record<ProfilePermissionLevel, { label: string; description: string }>
>;

export function lineSetBy(tool: string): string {
  return `Permissions set by ${tool}`;
}
export const LINE_CANNOT_RUN = "Cannot run at this level";

export interface PermissionRowState {
  level: ProfilePermissionLevel | undefined;
  proposed: boolean;
  linesDiffer: boolean;
  unknownLevel: boolean;
  lines: ProfileLineMode[];
}

interface PermissionCatalog {
  modes?: readonly (OfferedProfileMode & { label: string })[];
  defaultModeId?: string | null;
}

export type PermissionCatalogFor = (provider: string) => PermissionCatalog | undefined;

type ProviderTypeOf = (provider: string) => string;

export function permissionRowState(
  profile: Pick<AgentProfile, "permissionLevel">,
  lines: readonly ProfileModelEntry[],
  typeOf: ProviderTypeOf,
  catalogFor?: PermissionCatalogFor,
): PermissionRowState {
  const saved = profile.permissionLevel;
  const checkedLevels = new Set<ProfilePermissionLevel>();
  const results = lines.map((line): ProfileLineMode => {
    const provider = typeOf(line.provider);
    const ladder = profileLevelLadder(provider);
    const catalog = catalogFor?.(line.provider);
    if (saved !== undefined) {
      return resolveProfileLineMode(
        profile,
        line,
        provider,
        catalog?.modes,
        catalog?.defaultModeId,
      );
    }

    const modeId = line.modeId ?? catalog?.defaultModeId ?? undefined;
    const level = PROFILE_PERMISSION_LEVELS.find(
      (candidate) => ladder?.[candidate]?.mode === modeId && modeId !== undefined,
    );
    if (level && ladder?.[level]?.checkedBy === "vorteo") {
      checkedLevels.add(level);
      return { kind: "mode", modeId };
    }
    return { kind: "provider-set", modeId };
  });
  const proposed = PROFILE_PERMISSION_LEVELS.find((level) => checkedLevels.has(level));
  const savedLevel = isProfilePermissionLevel(saved) ? saved : undefined;
  return {
    level: saved === undefined ? proposed : savedLevel,
    proposed: saved === undefined,
    linesDiffer: checkedLevels.size > 1,
    unknownLevel: saved !== undefined && !isProfilePermissionLevel(saved),
    lines: results,
  };
}

function fallbackReason(
  provider: string,
  tool: string,
  level: ProfilePermissionLevel,
  catalog: PermissionCatalog | undefined,
): string | undefined {
  const exactMode = profileLevelLadder(provider)?.[level]?.mode;
  if (exactMode && (!catalog?.modes || catalog.modes.some((mode) => mode.id === exactMode))) {
    return undefined;
  }
  if (provider === "claude" && level === "auto") return "No Auto on this account";
  return `No ${PERMISSION_LEVEL_WORDS[level].label} in ${tool}`;
}

export function permissionLineDisplay(
  result: ProfileLineMode | undefined,
  provider: string,
  tool: string,
  level: ProfilePermissionLevel | undefined,
  catalog: PermissionCatalog | undefined,
): { runsAs?: string; reason?: string; mark?: string } {
  if (!result || result.kind === "unknown-level") return {};
  if (result.kind === "cannot-run") return { mark: LINE_CANNOT_RUN };
  const modeId = result.modeId ?? catalog?.defaultModeId;
  const unlistedLabel = provider === "codex" && modeId === "read-only" ? "Read Only" : modeId;
  const label = catalog?.modes?.find((mode) => mode.id === modeId)?.label ?? unlistedLabel;
  return {
    runsAs: label && result.steppedDown ? `↓ ${label}` : (label ?? undefined),
    reason:
      result.steppedDown && level ? fallbackReason(provider, tool, level, catalog) : undefined,
    mark: result.kind === "provider-set" ? lineSetBy(tool) : undefined,
  };
}

export const PERMISSION_LEVEL_CHOICES = PROFILE_PERMISSION_LEVELS.map((level) => ({
  id: level,
  value: level,
  label: PERMISSION_LEVEL_WORDS[level].label,
  description: PERMISSION_LEVEL_WORDS[level].description,
  testID: `profile-permissions-level-${level}`,
}));

/**
 * Choosing a new level ignores saved modes on providers with a ladder. On a provider without
 * one, retain its own mode unless the known unattended mode would exceed the chosen level.
 */
export function linesForSave(
  profile: Pick<AgentProfile, "permissionLevel">,
  lines: readonly ProfileModelEntry[],
  typeOf: ProviderTypeOf,
  catalogFor?: PermissionCatalogFor,
  choosingLevel = false,
): ProfileModelEntry[] {
  return lines.map((line) => {
    const next = structuredClone(line);
    if (profile.permissionLevel === undefined) return next;
    const provider = typeOf(line.provider);
    const catalog = catalogFor?.(line.provider);
    const input = choosingLevel && profileLevelLadder(provider) ? {} : line;
    const result = resolveProfileLineMode(
      profile,
      input,
      provider,
      catalog?.modes,
      catalog?.defaultModeId,
    );
    if (result.kind === "mode" || result.kind === "provider-set") {
      if (result.modeId === undefined) delete next.modeId;
      else next.modeId = result.modeId;
    } else if (choosingLevel && result.kind === "cannot-run") {
      delete next.modeId;
    }
    return next;
  });
}
