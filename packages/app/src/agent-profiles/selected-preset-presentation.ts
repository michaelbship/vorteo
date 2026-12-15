import type { AgentProfile } from "@getpaseo/protocol/messages";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { ProviderUsageView } from "@/provider-usage/types";
import { quotaReading } from "@/provider-usage/quota-reading";
import { resetCountLabel } from "@/provider-usage/reset-state";
import { presetNickname } from "./nickname";

type CaptionPart = string | null | undefined;

/**
 * A thread with a profile attached leads with its model and level ("Opus 5.5 · High · Deep
 * work"), or, as before, with the account and profile ("Personal Deep work · High"). One switch,
 * so the owner can choose between them.
 */
export type ProfileCaptionOrder = "model-first" | "profile-first";
export const PROFILE_CAPTION: ProfileCaptionOrder = "model-first";

interface SelectionInput {
  selectedProfileId?: string;
  selectedProfileName?: string;
  currentProvider?: string;
  currentModel?: string | null;
  /** Supplied only for a running conversation without a matching preset. */
  conversation?: {
    providerLabel?: string;
    modelLabel?: string;
    modeLabel?: string;
    /** A saved profile with the same settings. It is named, never attached. */
    matchingProfileName?: string | null;
  };
  /** The running conversation's model label, also when its attached profile matches. */
  runningModelLabel?: string | null;
  /** The model or level is a default nothing recorded, so the caption marks it. */
  modelIsDefault?: boolean;
  reasoningIsDefault?: boolean;
  /** Overrides PROFILE_CAPTION, the order of a profile-attached thread's caption. */
  profileCaption?: ProfileCaptionOrder;
  selected?: { name: string; provider: string };
  definitions: AgentProfile[] | null;
  compactName?: boolean;
  entries?: Pick<ProviderSnapshotEntry, "provider" | "label">[];
  view: ProviderUsageView;
  now: number;
  /** Available limit resets per account, such as free Claude or Codex resets. */
  resetCounts?: ReadonlyMap<string, number>;
  /** The effective reasoning level for this launch, such as "Medium". */
  reasoningLabel?: string | null;
}

const emptyLabel = "Choose profile";

const joined = (parts: CaptionPart[], separator: string) => parts.filter(Boolean).join(separator);

const prefixed = (prefix: string, value: CaptionPart) => (value ? `${prefix} ${value}` : null);

const markDefault = (label: CaptionPart, isDefault: boolean | undefined) =>
  label && isDefault ? `${label} (default)` : label;

export function selectedPresetPresentation(input: SelectionInput) {
  const fullName = input.selectedProfileName ?? input.selected?.name ?? emptyLabel;
  const { definition, providerId, model } = selectedPresetTarget(input);
  const account = selectedAccountCaption(input, providerId);
  const resetLabel = selectedResetLabel(input, providerId);
  const accountLabel = account?.caption;
  const conversation = input.conversation ? conversationCaptions(input, account) : null;
  const triggerLabel =
    conversation?.triggerLabel ??
    profileTriggerLabel(input, fullName, definition, accountLabel, resetLabel);
  const reading = quotaReading(input.view, providerId, input.now, { model });
  const { remaining, statusLabel } = reading;
  const showWarning = Boolean(input.selectedProfileId) && Boolean(reading.authRecovery);
  const showRing = Boolean(input.selectedProfileId) && Boolean(reading.window);
  const baseAccessibility =
    conversation?.accessibilityLabel ??
    (input.selectedProfileId ? `Profile (${fullName}, ${triggerLabel})` : emptyLabel);
  const accessibilityLabel = appendAccessibilityDetails(baseAccessibility, {
    account: input.conversation ? null : account,
    resetLabel,
    showWarning,
    showRing,
    remaining,
    statusLabel,
  });
  return { triggerLabel, showWarning, showRing, remaining, statusLabel, accessibilityLabel };
}

function selectedPresetTarget(input: SelectionInput) {
  const definition = input.definitions?.find((row) => row.id === input.selectedProfileId);
  const providerId = input.currentProvider ?? input.selected?.provider ?? definition?.provider;
  const model = input.currentModel ?? definition?.model;
  return { definition, providerId, model };
}

function appendAccessibilityDetails(
  base: string,
  details: {
    account: ReturnType<typeof selectedAccountCaption>;
    resetLabel: string | null;
    showWarning: boolean;
    showRing: boolean;
    remaining: number | null;
    statusLabel: string | null;
  },
): string {
  let label = base;
  if (details.account) label += `, account ${details.account.name}`;
  if (details.resetLabel) label += `, ${details.resetLabel} available`;
  if (details.showWarning) label += ", account disconnected, open profiles to reconnect";
  if (details.showRing) label += usageAccessibilityLabel(details.remaining, details.statusLabel);
  return label;
}

function conversationCaptions(
  input: SelectionInput,
  account: ReturnType<typeof selectedAccountCaption>,
) {
  const conversation = input.conversation!;
  const accountCaption = account?.caption ?? input.currentProvider ?? conversation.providerLabel;
  const accountName = account?.name ?? input.currentProvider ?? conversation.providerLabel;
  const lead = [
    markDefault(conversation.modelLabel, input.modelIsDefault),
    markDefault(input.reasoningLabel, input.reasoningIsDefault),
  ];
  const rest = [
    conversation.modeLabel,
    accountCaption,
    prefixed("matches", conversation.matchingProfileName),
  ];
  const short = input.compactName === true && lead.some(Boolean);
  const triggerLabel = joined(short ? lead : [...lead, ...rest], " · ") || emptyLabel;
  const settings = joined(
    [
      prefixed("model", lead[0]),
      prefixed("reasoning", lead[1]),
      prefixed("permissions", conversation.modeLabel),
      prefixed("account", accountName),
      prefixed("matches profile", conversation.matchingProfileName),
    ],
    ", ",
  );
  return {
    triggerLabel,
    accessibilityLabel: settings ? `Current settings: ${settings}` : emptyLabel,
  };
}

function profileTriggerLabel(
  input: SelectionInput,
  fullName: string,
  definition: AgentProfile | undefined,
  account?: string,
  reset?: string | null,
) {
  const profileLabel =
    input.compactName !== false && input.selectedProfileId
      ? presetNickname({ name: fullName, nickname: definition?.nickname })
      : fullName;
  const reasoning = selectedReasoningLabel(input);
  const modelFirst = (input.profileCaption ?? PROFILE_CAPTION) === "model-first";
  if (modelFirst && input.runningModelLabel && input.selectedProfileId) {
    const model = markDefault(input.runningModelLabel, input.modelIsDefault);
    const level = markDefault(reasoning, input.reasoningIsDefault);
    const parts = input.compactName === true ? [model, level] : [model, level, profileLabel, reset];
    return joined(parts, " · ");
  }
  return joined([account ? `${account} ${profileLabel}` : profileLabel, reasoning, reset], " · ");
}

function selectedAccountCaption(input: SelectionInput, providerId: string | undefined) {
  if (!input.selectedProfileId && !input.conversation) return null;
  const name = input.entries?.find((entry) => entry.provider === providerId)?.label;
  if (!name) return null;
  const numberedCodex = name.match(/^Codex\s+(\d+)\b/i);
  const caption = numberedCodex ? `C${numberedCodex[1]}` : name;
  return { name, caption };
}

function selectedReasoningLabel(input: SelectionInput) {
  return input.selectedProfileId ? input.reasoningLabel : null;
}

function selectedResetLabel(input: SelectionInput, providerId: string | undefined) {
  if (!input.selectedProfileId || !providerId) return null;
  const count = input.resetCounts?.get(providerId);
  return count ? resetCountLabel(count) : null;
}

function usageAccessibilityLabel(remaining: number | null, statusLabel: string | null) {
  const remainingLabel =
    remaining === null ? ", usage unavailable" : `, ${Math.round(remaining)} percent remaining`;
  return remainingLabel + (statusLabel ? `, ${statusLabel}` : "");
}
