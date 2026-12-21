import {
  resolveProfileNodeAccess,
  type AgentProfile,
  type ProfileLibrary,
} from "@getpaseo/protocol/agent-profile";
import type { SkillInstallation, SkillPolicy } from "@getpaseo/protocol/skill-library";

export type SkillOwnerKind = SkillInstallation["owner"];

export interface ThreadSkillItem {
  readonly identity: string;
  readonly name: string;
  readonly description: string;
  readonly owner: SkillOwnerKind;
  readonly ownerLabel: string;
}

export interface ThreadSkippedSkill {
  readonly identity: string;
  readonly name: string;
  readonly ownerLabel: string;
  readonly reason: string;
  readonly isIssue: boolean;
}

export interface ThreadSkillGroup {
  readonly owner: SkillOwnerKind;
  readonly label: string;
  readonly skills: readonly ThreadSkillItem[];
}

export interface ThreadSkillClassification {
  readonly active: readonly ThreadSkillItem[];
  readonly skipped: readonly ThreadSkippedSkill[];
  readonly groupedActive: readonly ThreadSkillGroup[];
}

export interface ThreadSetupSummary {
  readonly profileLabel: string;
  readonly hasProfile: boolean;
  readonly recipeLine: string;
  readonly rulesLine: string;
  readonly accessLine: string;
}

const OWNER_PRIORITY: Record<SkillOwnerKind, number> = {
  project: 0,
  personal: 1,
  vorteo: 2,
  plugin: 3,
  provider: 4,
};

const OWNER_LABELS: Record<SkillOwnerKind, string> = {
  project: "Project",
  personal: "Personal",
  vorteo: "Vorteo",
  plugin: "Plugin",
  provider: "Provider",
};

const OWNER_GROUP_ORDER: readonly SkillOwnerKind[] = [
  "project",
  "personal",
  "vorteo",
  "plugin",
  "provider",
];

const PROVIDER_DISPLAY: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  copilot: "Copilot",
  cursor: "Cursor",
  pi: "Pi",
  omp: "Oh My Pi",
};

function providerDisplayName(providerType: string): string {
  return PROVIDER_DISPLAY[providerType] ?? providerType;
}

export function findThreadProfile(
  library: ProfileLibrary | null | undefined,
  agentProfile: { id: string; canonicalId?: string } | undefined,
): AgentProfile | undefined {
  if (!library || !agentProfile) return undefined;
  const targets = [agentProfile.canonicalId, agentProfile.id].filter((id): id is string =>
    Boolean(id),
  );
  for (const target of targets) {
    const aliased = library.aliases?.[target] ?? target;
    const match = library.profiles.find(
      (profile) => profile.id === target || profile.id === aliased,
    );
    if (match) return match;
  }
  return undefined;
}

function describeAccessLine(
  savedProfile: AgentProfile | undefined,
  attachedNodeIds: readonly string[] | undefined,
  hostExcluded: boolean | undefined,
): string {
  const nodePolicy = savedProfile ? resolveProfileNodeAccess(savedProfile.nodeAccess) : null;
  if (nodePolicy?.mode === "none") return "Profile set to chat only";
  const attachedCount = attachedNodeIds?.length ?? 0;
  if (attachedCount === 0) return "Host";
  const noun = attachedCount === 1 ? "node" : "nodes";
  return hostExcluded
    ? `${attachedCount} remote ${noun} preferred`
    : `Host + ${attachedCount} ${noun}`;
}

/** Summarizes active profile, model/effort/mode recipe, rule freshness, and tool/node access. */
export function buildThreadSetupSummary(input: {
  agentProfile?: { id: string; name: string; canonicalId?: string };
  savedProfile?: AgentProfile;
  providerLabel: string;
  modelLabel?: string | null;
  thinkingLabel?: string | null;
  modeLabel?: string | null;
  attachedNodeIds?: readonly string[];
  hostExcluded?: boolean;
}): ThreadSetupSummary {
  const profileName = input.savedProfile?.name ?? input.agentProfile?.name;
  const recipeLine = [
    input.modelLabel?.trim() || input.providerLabel,
    input.thinkingLabel?.trim() || null,
    input.modeLabel?.trim() || null,
  ]
    .filter(Boolean)
    .join(" · ");
  const hasCustomInstructions = Boolean(input.savedProfile?.instructions?.trim());
  const rulesLine = hasCustomInstructions
    ? "Repo rules refresh on resume · Profile rules pinned"
    : "Repo rules refresh on resume";

  return {
    profileLabel: profileName ?? "Manual",
    hasProfile: Boolean(profileName),
    recipeLine,
    rulesLine,
    accessLine: describeAccessLine(input.savedProfile, input.attachedNodeIds, input.hostExcluded),
  };
}

function chooseCanonicalSkill(
  current: SkillInstallation | undefined,
  candidate: SkillInstallation,
  providerType: string,
): SkillInstallation {
  if (!current) return candidate;
  const curMatches = current.providers.includes(providerType);
  const nextMatches = candidate.providers.includes(providerType);
  if (nextMatches !== curMatches) return nextMatches ? candidate : current;
  const curClean = current.issues.length === 0;
  const nextClean = candidate.issues.length === 0;
  if (nextClean !== curClean) return nextClean ? candidate : current;
  return OWNER_PRIORITY[candidate.owner] < OWNER_PRIORITY[current.owner] ? candidate : current;
}

function policySkipReason(
  skill: SkillInstallation,
  policy: SkillPolicy | undefined,
): string | null {
  if (!policy) return null;
  if (policy.mode === "none") {
    if (skill.owner === "vorteo" || skill.owner === "provider") return null;
    return "Off in profile (no optional skills)";
  }
  if (policy.mode === "selected") {
    if (policy.skills.includes(skill.identity)) return null;
    if (skill.owner === "vorteo" || skill.owner === "provider") return null;
    return "Not selected in profile";
  }
  if (policy.exclude.includes(skill.identity)) {
    return "Excluded by profile";
  }
  return null;
}

/**
 * Classifies discovered skills for a thread's provider type and profile skill policy into
 * active skills (grouped by source) and skipped/invalid skills with plain-English reasons.
 */
export function classifyThreadSkills(input: {
  skills: readonly SkillInstallation[];
  providerType: string;
  policy?: SkillPolicy;
}): ThreadSkillClassification {
  const byIdentity = new Map<string, SkillInstallation>();
  for (const skill of input.skills) {
    byIdentity.set(
      skill.identity,
      chooseCanonicalSkill(byIdentity.get(skill.identity), skill, input.providerType),
    );
  }

  const active: ThreadSkillItem[] = [];
  const skipped: ThreadSkippedSkill[] = [];

  for (const skill of byIdentity.values()) {
    const ownerLabel = OWNER_LABELS[skill.owner];
    if (skill.issues.length > 0) {
      skipped.push({
        identity: skill.identity,
        name: skill.name,
        ownerLabel,
        reason: skill.issues[0] ?? "Skill needs attention",
        isIssue: true,
      });
      continue;
    }
    if (!skill.providers.includes(input.providerType)) {
      skipped.push({
        identity: skill.identity,
        name: skill.name,
        ownerLabel,
        reason: `Not available on ${providerDisplayName(input.providerType)}`,
        isIssue: false,
      });
      continue;
    }
    const policyReason = policySkipReason(skill, input.policy);
    if (policyReason) {
      skipped.push({
        identity: skill.identity,
        name: skill.name,
        ownerLabel,
        reason: policyReason,
        isIssue: false,
      });
      continue;
    }
    active.push({
      identity: skill.identity,
      name: skill.name,
      description: skill.description,
      owner: skill.owner,
      ownerLabel,
    });
  }

  active.sort(
    (a, b) => OWNER_PRIORITY[a.owner] - OWNER_PRIORITY[b.owner] || a.name.localeCompare(b.name),
  );
  skipped.sort((a, b) => Number(b.isIssue) - Number(a.isIssue) || a.name.localeCompare(b.name));

  const groupedActive: ThreadSkillGroup[] = [];
  for (const owner of OWNER_GROUP_ORDER) {
    const groupSkills = active.filter((skill) => skill.owner === owner);
    if (groupSkills.length > 0) {
      groupedActive.push({ owner, label: OWNER_LABELS[owner], skills: groupSkills });
    }
  }

  return { active, skipped, groupedActive };
}
