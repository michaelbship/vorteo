import type { AgentProfile } from "@getpaseo/protocol/messages";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { ProviderUsageView } from "@/provider-usage/types";
import { quotaReading } from "@/provider-usage/quota-reading";
import { resetCountLabel } from "@/provider-usage/reset-state";
import { presetNickname } from "./nickname";

interface SelectionInput {
  selectedProfileId?: string;
  selectedProfileName?: string;
  currentProvider?: string;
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
  /** The thread's model, so a model's own limit (Claude's "Weekly · Fable") reads as that model's. */
  currentModel?: string | null;
}
export function selectedPresetPresentation(input: SelectionInput) {
  const emptyLabel = "Choose profile";
  const fullName = input.selectedProfileName ?? input.selected?.name ?? emptyLabel;
  const definition = input.definitions?.find((row) => row.id === input.selectedProfileId);
  const profileLabel =
    input.compactName !== false && input.selectedProfileId
      ? presetNickname({ name: fullName, nickname: definition?.nickname })
      : fullName;
  const providerId = input.currentProvider ?? input.selected?.provider ?? definition?.provider;
  const account = selectedAccountCaption(input, providerId);
  const resetLabel = selectedResetLabel(input, providerId);
  const triggerLabel = [
    account ? `${account.caption} ${profileLabel}` : profileLabel,
    selectedReasoningLabel(input),
    resetLabel,
  ]
    .filter(Boolean)
    .join(" · ");
  const reading = quotaReading(input.view, providerId, input.now, {
    model: selectedModel(input, definition),
  });
  const { remaining, statusLabel } = reading;
  const accountRemaining = ringAccountRemaining(reading);
  const showWarning = Boolean(input.selectedProfileId) && Boolean(reading.authRecovery);
  const showRing = Boolean(input.selectedProfileId) && Boolean(reading.window);
  let accessibilityLabel = input.selectedProfileId
    ? `Profile (${fullName}, ${triggerLabel})`
    : emptyLabel;
  if (account) accessibilityLabel += `, account ${account.name}`;
  if (resetLabel) accessibilityLabel += `, ${resetLabel} available`;
  if (showWarning) accessibilityLabel += ", account disconnected, open profiles to reconnect";
  if (showRing) accessibilityLabel += ringAccessibilityLabel(reading, accountRemaining);
  return {
    triggerLabel,
    showWarning,
    showRing,
    remaining,
    accountRemaining,
    statusLabel,
    accessibilityLabel,
  };
}

function selectedModel(input: SelectionInput, definition: AgentProfile | undefined) {
  return input.currentModel ?? definition?.model;
}

/** The ring's outer arc: shown only when the model's own limit is below the account's. */
function ringAccountRemaining(reading: ReturnType<typeof quotaReading>) {
  return reading.modelLimit ? reading.accountRemaining : null;
}

function selectedAccountCaption(input: SelectionInput, providerId: string | undefined) {
  if (!input.selectedProfileId) return null;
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

function ringAccessibilityLabel(
  { remaining, statusLabel, modelLimit }: ReturnType<typeof quotaReading>,
  accountRemaining: number | null,
) {
  if (!modelLimit) return usageAccessibilityLabel(remaining, statusLabel);
  const label = modelLimitAccessibilityLabel(modelLimit.label, remaining, accountRemaining);
  return statusLabel ? `${label}, ${statusLabel}` : label;
}

/** ", Weekly · Fable limit 0 percent remaining, other models on this account 60 percent". */
function modelLimitAccessibilityLabel(
  label: string,
  remaining: number | null,
  accountRemaining: number | null,
) {
  const own = `, ${label} limit ${Math.round(remaining ?? 0)} percent remaining`;
  return accountRemaining === null
    ? own
    : `${own}, other models on this account ${Math.round(accountRemaining)} percent`;
}

function usageAccessibilityLabel(remaining: number | null, statusLabel: string | null) {
  const remainingLabel =
    remaining === null ? ", usage unavailable" : `, ${Math.round(remaining)} percent remaining`;
  return remainingLabel + (statusLabel ? `, ${statusLabel}` : "");
}
