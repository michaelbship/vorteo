import type { AgentProfile, ProfileModelEntry } from "./agent-profile.js";

/**
 * COMPAT(profilePermissionLevel): added 2026-12-19. A Host that does not know a level refuses
 * only that profile. A writer saves the resolved mode on each model line, so a reader that
 * ignores the optional field still launches with the saved mode. No capability gate is needed.
 */
export const PROFILE_PERMISSION_LEVELS = [
  "read-only",
  "ask-first",
  "accept-edits",
  "auto",
  "full-access",
] as const;
export type ProfilePermissionLevel = (typeof PROFILE_PERMISSION_LEVELS)[number];

type LadderCell = Readonly<{ mode: string; checkedBy: "vorteo" | "tool" }>;
type Ladder = Readonly<Partial<Record<ProfilePermissionLevel, LadderCell>>>;

const COPILOT_AGENT = "https://agentclientprotocol.com/protocol/session-modes#agent";
const COPILOT_PLAN = "https://agentclientprotocol.com/protocol/session-modes#plan";

export const PROFILE_LEVEL_LADDER: Readonly<Partial<Record<string, Ladder>>> = {
  claude: {
    "read-only": { mode: "plan", checkedBy: "vorteo" },
    "ask-first": { mode: "default", checkedBy: "vorteo" },
    "accept-edits": { mode: "acceptEdits", checkedBy: "vorteo" },
    auto: { mode: "auto", checkedBy: "vorteo" },
    "full-access": { mode: "bypassPermissions", checkedBy: "vorteo" },
  },
  codex: {
    "read-only": { mode: "read-only", checkedBy: "vorteo" },
    "accept-edits": { mode: "auto", checkedBy: "vorteo" },
    auto: { mode: "auto-review", checkedBy: "vorteo" },
    "full-access": { mode: "full-access", checkedBy: "vorteo" },
  },
  antigravity: {
    "read-only": { mode: "plan", checkedBy: "tool" },
    "ask-first": { mode: "default", checkedBy: "tool" },
    "accept-edits": { mode: "accept-edits", checkedBy: "tool" },
    auto: { mode: "auto", checkedBy: "tool" },
    "full-access": { mode: "full-access", checkedBy: "vorteo" },
  },
  copilot: {
    "read-only": { mode: COPILOT_PLAN, checkedBy: "tool" },
    "ask-first": { mode: COPILOT_AGENT, checkedBy: "tool" },
    "full-access": { mode: "allow-all", checkedBy: "vorteo" },
  },
  opencode: {
    "read-only": { mode: "plan", checkedBy: "tool" },
    "ask-first": { mode: "build", checkedBy: "tool" },
    "full-access": { mode: "full-access", checkedBy: "vorteo" },
  },
  omp: {
    "ask-first": { mode: "ask", checkedBy: "vorteo" },
    "full-access": { mode: "full", checkedBy: "vorteo" },
  },
  grok: { "full-access": { mode: "full-access", checkedBy: "vorteo" } },
};

export const UNVERIFIABLE_LINE_RULE: "keep-marked" | "refuse" = "keep-marked";

export function isProfilePermissionLevel(value: unknown): value is ProfilePermissionLevel {
  return (PROFILE_PERMISSION_LEVELS as readonly unknown[]).includes(value);
}

export function profileLevelLadder(providerType: string): Ladder | undefined {
  return Object.hasOwn(PROFILE_LEVEL_LADDER, providerType)
    ? PROFILE_LEVEL_LADDER[providerType]
    : undefined;
}

export type OfferedProfileMode = Readonly<{ id: string; isUnattended?: boolean }>;

export type ProfileLineMode =
  | { kind: "mode" | "provider-set"; modeId: string | undefined; steppedDown?: true }
  | { kind: "cannot-run" }
  | { kind: "unknown-level"; level: string };

function fromLadderCell(cell: LadderCell, steppedDown: boolean): ProfileLineMode {
  return {
    kind: cell.checkedBy === "vorteo" ? "mode" : "provider-set",
    modeId: cell.mode,
    ...(steppedDown ? { steppedDown: true } : {}),
  };
}

const KNOWN_UNATTENDED_MODES = new Set([
  "bypassPermissions",
  "full-access",
  "yolo",
  "unattended",
  "dangerouslySkipPermissions",
]);

function resolveUnverifiableMode(
  providerType: string,
  level: ProfilePermissionLevel,
  lineMode: string | undefined,
  offeredModes: readonly OfferedProfileMode[] | undefined,
  defaultModeId: string | null | undefined,
): ProfileLineMode {
  if (level === "full-access") {
    const unattended = offeredModes?.find((mode) => mode.isUnattended);
    if (unattended && providerType !== "pi") return { kind: "mode", modeId: unattended.id };
  } else if (
    offeredModes?.some((mode) => mode.isUnattended && mode.id === (lineMode ?? defaultModeId))
  ) {
    const narrower = offeredModes.find((mode) => !mode.isUnattended);
    if (!narrower) return { kind: "cannot-run" };
    return { kind: "provider-set", modeId: narrower.id };
  } else if (!offeredModes && lineMode && KNOWN_UNATTENDED_MODES.has(lineMode)) {
    return { kind: "cannot-run" };
  }
  return UNVERIFIABLE_LINE_RULE === "keep-marked"
    ? { kind: "provider-set", modeId: lineMode }
    : { kind: "cannot-run" };
}

/**
 * Resolve a line for launch or display. The editor supplies the account's mode list and its
 * default when known. Launch callers use the saved line and the shared ladder.
 */
export function resolveProfileLineMode(
  profile: Pick<AgentProfile, "permissionLevel">,
  line: Pick<ProfileModelEntry, "modeId">,
  providerType: string,
  offeredModes?: readonly OfferedProfileMode[],
  defaultModeId?: string | null,
): ProfileLineMode {
  const level = profile.permissionLevel;
  const lineMode = line.modeId?.trim() || undefined;
  if (level === undefined) return { kind: "mode", modeId: lineMode };
  if (!isProfilePermissionLevel(level)) return { kind: "unknown-level", level };
  const ladder = profileLevelLadder(providerType);
  if (!ladder)
    return resolveUnverifiableMode(providerType, level, lineMode, offeredModes, defaultModeId);

  const eligible = PROFILE_PERMISSION_LEVELS.slice(0, PROFILE_PERMISSION_LEVELS.indexOf(level) + 1);
  for (const candidate of eligible) {
    const cell = ladder[candidate];
    if (cell && cell.mode === lineMode) return fromLadderCell(cell, candidate !== level);
  }
  for (const candidate of eligible.toReversed()) {
    const cell = ladder[candidate];
    if (
      cell &&
      (offeredModes === undefined ||
        (providerType === "codex" && candidate === "read-only") ||
        offeredModes.some((mode) => mode.id === cell.mode))
    ) {
      return fromLadderCell(cell, candidate !== level);
    }
  }
  return { kind: "cannot-run" };
}

export function linesThatCannotRun(
  profile: Pick<AgentProfile, "permissionLevel">,
  lines: readonly ProfileModelEntry[],
  typeOf: (provider: string) => string,
): ProfileModelEntry[] {
  return lines.filter(
    (line) => resolveProfileLineMode(profile, line, typeOf(line.provider)).kind === "cannot-run",
  );
}

export function linesForPermissionLevel(
  profile: Pick<AgentProfile, "permissionLevel">,
  lines: readonly ProfileModelEntry[],
  typeOf: (provider: string) => string,
): ProfileModelEntry[] {
  return lines.map((line) => {
    const next = structuredClone(line);
    const result = resolveProfileLineMode(profile, line, typeOf(line.provider));
    if (result.kind === "mode" || result.kind === "provider-set") {
      if (result.modeId === undefined) delete next.modeId;
      else next.modeId = result.modeId;
    }
    return next;
  });
}
