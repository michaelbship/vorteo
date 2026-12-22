/**
 * Canonical 20-colour project identity ring persisted by the daemon.
 * Ring #1-#10 are the primary vivid hues (non-status hues first, status-adjacent orange/red last);
 * Ring #11-#20 expand into deep jewel/earthy and airy pastel hues so projects 1-20 all receive
 * perceptually distinct colours (CIEDE2000 >= 14.5 across both dark and light themes).
 */
export const PROJECT_COLOR_RING_NAMES = [
  "blue",
  "yellow",
  "cyan",
  "green",
  "magenta",
  "violet",
  "pink",
  "lime",
  "orange",
  "red",
  "brown",
  "mint",
  "wine",
  "navy",
  "sand",
  "forest",
  "lavender",
  "olive",
  "plum",
  "ice",
] as const;

export type ProjectColorRingName = (typeof PROJECT_COLOR_RING_NAMES)[number];

/** Explicit neutral grey choice ("None (grey)") separate from the 20 chromatic ring hues. */
export const PROJECT_COLOR_NEUTRAL = "neutral" as const;

const ALLOWED_PROJECT_COLORS = new Set<string>([
  ...PROJECT_COLOR_RING_NAMES,
  PROJECT_COLOR_NEUTRAL,
]);

export function normalizeProjectColorInput(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length === 0 ? null : trimmed;
}

export function isAllowedProjectColor(value: string): boolean {
  return ALLOWED_PROJECT_COLORS.has(value);
}

export interface ProjectColorAssignmentCandidate {
  readonly projectId: string;
  readonly color?: string | null;
  readonly colorChosen?: boolean;
  readonly archivedAt?: string | null;
  readonly createdAt: string;
}

export interface AutoProjectColorReassignment {
  readonly projectId: string;
  readonly nextColor: ProjectColorRingName;
}

/**
 * Picks the next colour from the 20-colour ring for a newly created or reset project:
 * 1. First unused colour in ring order across active (non-archived) projects.
 * 2. Once all 20 are in use, picks the least-used ring colour (ties broken by ring order),
 *    avoiding the most recently created active project's colour whenever another tied colour exists.
 */
export function pickNextProjectColor(
  existingProjects: readonly ProjectColorAssignmentCandidate[],
  excludeProjectId?: string,
): ProjectColorRingName {
  const counts = new Map<ProjectColorRingName, number>(
    PROJECT_COLOR_RING_NAMES.map((name) => [name, 0]),
  );

  let latestCreatedAt = -Infinity;
  let latestProjectId = "";
  let latestColor: string | null = null;

  for (const project of existingProjects) {
    if (project.archivedAt || project.projectId === excludeProjectId) continue;
    const assigned = project.color;
    if (assigned && counts.has(assigned as ProjectColorRingName)) {
      const ringName = assigned as ProjectColorRingName;
      counts.set(ringName, (counts.get(ringName) ?? 0) + 1);
    }
    const createdMs = Date.parse(project.createdAt);
    const comparableTime = Number.isFinite(createdMs) ? createdMs : 0;
    if (
      comparableTime > latestCreatedAt ||
      (comparableTime === latestCreatedAt && project.projectId.localeCompare(latestProjectId) > 0)
    ) {
      latestCreatedAt = comparableTime;
      latestProjectId = project.projectId;
      latestColor = assigned ?? null;
    }
  }

  let minCount = Infinity;
  for (const count of counts.values()) {
    if (count < minCount) minCount = count;
  }

  const leastUsed = PROJECT_COLOR_RING_NAMES.filter((name) => counts.get(name) === minCount);
  const nonAdjacent = leastUsed.find((name) => name !== latestColor);
  return nonAdjacent ?? leastUsed[0] ?? PROJECT_COLOR_RING_NAMES[0];
}

function compareCandidateOrder(
  left: ProjectColorAssignmentCandidate,
  right: ProjectColorAssignmentCandidate,
): number {
  return (
    Date.parse(left.createdAt) - Date.parse(right.createdAt) ||
    left.projectId.localeCompare(right.projectId)
  );
}

/**
 * When the owner explicitly chooses a chromatic colour for `claimedProjectId`, moves any other
 * active auto-assigned project (`colorChosen !== true`) off that colour to the next unused ring
 * slot so owner choices never collide with automatic assignments.
 */
export function planAutoColorReassignmentsForClaim(
  existingProjects: readonly ProjectColorAssignmentCandidate[],
  claimedProjectId: string,
  claimedColor: string,
): AutoProjectColorReassignment[] {
  if (claimedColor === PROJECT_COLOR_NEUTRAL || !isAllowedProjectColor(claimedColor)) {
    return [];
  }

  const working: ProjectColorAssignmentCandidate[] = existingProjects.map((project) =>
    project.projectId === claimedProjectId
      ? { ...project, color: claimedColor, colorChosen: true }
      : project,
  );
  const colliding = working
    .filter(
      (project) =>
        !project.archivedAt &&
        project.projectId !== claimedProjectId &&
        project.colorChosen !== true &&
        project.color === claimedColor,
    )
    .sort(compareCandidateOrder);

  const reassignments: AutoProjectColorReassignment[] = [];
  for (const project of colliding) {
    const nextColor = pickNextProjectColor(working, project.projectId);
    if (nextColor === project.color) continue;
    const index = working.findIndex((entry) => entry.projectId === project.projectId);
    if (index >= 0) {
      working[index] = { ...project, color: nextColor, colorChosen: false };
    }
    reassignments.push({ projectId: project.projectId, nextColor });
  }
  return reassignments;
}

/**
 * Resolves any persisted collision where an active auto-assigned project (`colorChosen !== true`)
 * shares a chromatic colour with an active owner-chosen project (`colorChosen === true`).
 */
export function planAutoColorReassignmentsForStartup(
  existingProjects: readonly ProjectColorAssignmentCandidate[],
): AutoProjectColorReassignment[] {
  const chosenColors = new Set<string>();
  for (const project of existingProjects) {
    if (
      !project.archivedAt &&
      project.colorChosen === true &&
      project.color &&
      project.color !== PROJECT_COLOR_NEUTRAL &&
      isAllowedProjectColor(project.color)
    ) {
      chosenColors.add(project.color);
    }
  }
  if (chosenColors.size === 0) return [];

  const working = [...existingProjects];
  const colliding = working
    .filter(
      (project) =>
        !project.archivedAt &&
        project.colorChosen !== true &&
        typeof project.color === "string" &&
        chosenColors.has(project.color),
    )
    .sort(compareCandidateOrder);

  const reassignments: AutoProjectColorReassignment[] = [];
  for (const project of colliding) {
    const nextColor = pickNextProjectColor(working, project.projectId);
    if (nextColor === project.color) continue;
    const index = working.findIndex((entry) => entry.projectId === project.projectId);
    if (index >= 0) {
      working[index] = { ...project, color: nextColor, colorChosen: false };
    }
    reassignments.push({ projectId: project.projectId, nextColor });
  }
  return reassignments;
}
