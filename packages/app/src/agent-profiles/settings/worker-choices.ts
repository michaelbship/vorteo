import type { MutableDaemonConfig, AgentProfile } from "@getpaseo/protocol/messages";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import {
  canonicalProfileId,
  materializeSharedProfiles,
  resolveProviderType,
  sharedWorkflowProfileId,
  type ProviderAncestry,
} from "@getpaseo/protocol/provider-preferences";
import type { ExecutionEnvironmentKind } from "@getpaseo/protocol/execution-installation";

interface WorkerChoice {
  id: string;
  value: string;
  label: string;
  description?: string;
}

interface WorkerChoiceInput {
  profiles: readonly AgentProfile[];
  entries: readonly ProviderSnapshotEntry[];
  providers: Readonly<Record<string, ProviderAncestry>>;
  supervisor: { id: string; provider: string };
  selectedWorkerId: string;
  originalWorkerId?: string;
  environment?: ExecutionEnvironmentKind;
}

function eligibleWorkerProfiles(input: WorkerChoiceInput) {
  const family = resolveProviderType(input.supervisor.provider, input.providers);
  return input.profiles.filter((profile) => {
    if (
      !profile.model?.trim() ||
      (profile.workerProfileIds?.length ?? (profile.workerProfileId ? 1 : 0))
    )
      return false;
    if (input.environment && profile.excludedEnvironments?.includes(input.environment))
      return false;
    const sameFamily = resolveProviderType(profile.provider, input.providers) === family;
    const ownAccountView =
      profile.id === sharedWorkflowProfileId(profile.provider, input.supervisor.id);
    if (profile.id === input.supervisor.id || (sameFamily && ownAccountView)) return false;
    const entry = input.entries.find((candidate) => candidate.provider === profile.provider);
    if (!entry?.enabled || entry.status !== "ready") return false;
    return (
      entry.models?.some((model) => model.id === profile.model && model.isSelectable !== false) ===
      true
    );
  });
}

export function workerTeamChoices(
  input: WorkerChoiceInput,
  preferences: MutableDaemonConfig["sharedProviderPreferences"],
  selected: readonly string[],
): WorkerChoice[] {
  const choices = new Map<string, WorkerChoice>();
  for (const profile of eligibleWorkerProfiles(input)) {
    const id = preferences
      ? canonicalProfileId(profile.id, preferences, input.providers)
      : profile.id;
    const family = resolveProviderType(profile.provider, input.providers);
    const entry = input.entries.find((candidate) => candidate.provider === family);
    choices.set(id, { id, value: id, label: profile.name, description: entry?.label ?? family });
  }
  for (const id of selected) {
    if (!choices.has(id)) {
      const name = input.profiles.find((profile) => profile.id === id)?.name;
      choices.set(id, {
        id,
        value: id,
        label: name ?? id,
        description: "Unavailable in this environment",
      });
    }
  }
  return [...choices.values()];
}

/**
 * Worker profiles to choose from. A profile names no account for its helpers, so every eligible
 * worker is offered, labelled with the account it was saved on.
 */
export function workerChoices(input: WorkerChoiceInput) {
  const selectedWorkerId = localWorkerId(input);
  const selected = input.profiles.find((profile) => profile.id === selectedWorkerId);
  const eligible = eligibleWorkerProfiles(input);
  const profiles: WorkerChoice[] = eligible.map((profile) => {
    const entry = input.entries.find((candidate) => candidate.provider === profile.provider);
    const model = entry?.models?.find((candidate) => candidate.id === profile.model);
    const modelLabel = model?.label ?? profile.model;
    return {
      id: profile.id,
      value: profile.id,
      label: profile.name,
      description: entry?.label ? `${entry.label} · ${modelLabel}` : modelLabel,
    };
  });
  const profileDisplay = profiles.find((option) => option.value === selectedWorkerId) ?? {
    label: selected?.name ?? "Saved worker profile unavailable",
    description: selected?.model ?? selectedWorkerId,
  };
  const unavailable =
    Boolean(input.selectedWorkerId) && !eligible.some((profile) => profile.id === selectedWorkerId);
  return { profiles, profileDisplay, unavailable, selectedWorkerId };
}

function localWorkerId(input: WorkerChoiceInput): string {
  // Installation references can differ from local account IDs. Display the runtime's
  // materialized binding until the user explicitly changes the saved worker.
  const supervisor = input.profiles.find(
    (profile) =>
      profile.id === input.supervisor.id ||
      profile.id === sharedWorkflowProfileId(input.supervisor.provider, input.supervisor.id),
  );
  return input.originalWorkerId && input.selectedWorkerId === input.originalWorkerId
    ? (supervisor?.workerProfileId ?? input.selectedWorkerId)
    : input.selectedWorkerId;
}

export function workerAccountProfiles(
  config: MutableDaemonConfig | null | undefined,
  entries: readonly ProviderSnapshotEntry[],
  profiles: readonly AgentProfile[],
  legacyProfiles: readonly AgentProfile[],
  selectedWorkerId: string,
): AgentProfile[] {
  const accountProfiles = config?.sharedProviderPreferences
    ? materializeSharedProfiles({
        preferences: config.sharedProviderPreferences,
        providers: config.providers,
        providerIds: entries.map((entry) => entry.provider),
      })
    : [...profiles];
  return [
    ...accountProfiles,
    ...legacyProfiles.filter(
      (entry) =>
        entry.id === selectedWorkerId &&
        !accountProfiles.some((candidate) => candidate.id === entry.id),
    ),
  ];
}
