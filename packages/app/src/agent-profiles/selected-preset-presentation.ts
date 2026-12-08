import type { AgentProfile } from "@getpaseo/protocol/messages";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { ProviderUsageView } from "@/provider-usage/types";
import { familyName, quotaReading } from "@/provider-usage/quota-reading";
import {
  ringReading,
  ringSpokenLabel,
  type RingLimit,
  type RingReading,
} from "@/provider-usage/ring-reading";
import type { ProviderUsageWindow } from "@/provider-usage/types";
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
  const { statusLabel } = reading;
  const ring = presetRing(reading, account);
  const showWarning = Boolean(input.selectedProfileId) && Boolean(reading.authRecovery);
  const showRing = Boolean(input.selectedProfileId) && Boolean(reading.window);
  let accessibilityLabel = input.selectedProfileId
    ? `Profile (${fullName}, ${triggerLabel})`
    : emptyLabel;
  if (account) accessibilityLabel += `, account ${account.name}`;
  if (resetLabel) accessibilityLabel += `, ${resetLabel} available`;
  if (showWarning) accessibilityLabel += ", account disconnected, open profiles to reconnect";
  if (showRing) accessibilityLabel += ringSpokenLabel(ring, statusLabel);
  return {
    triggerLabel,
    showWarning,
    showRing,
    /** The number in the ring. */
    remaining: ring.value,
    ring,
    statusLabel,
    accessibilityLabel,
  };
}

function selectedModel(input: SelectionInput, definition: AgentProfile | undefined) {
  return input.currentModel ?? definition?.model;
}

function ringLimit(window: ProviderUsageWindow | null, name: string): RingLimit | null {
  if (!window || window.remainingPct === undefined || window.remainingPct === null) return null;
  return { name, remaining: window.remainingPct, resetsAt: window.resetsAt };
}

/**
 * The account's own limit and, when the thread's model has one, the model's own limit beside it.
 * A reading made only of other models' limits shows its limiting window alone.
 */
function presetRing(
  reading: ReturnType<typeof quotaReading>,
  caption: { name: string } | null,
): RingReading {
  const name = caption?.name ?? "Account";
  const family = reading.modelWindow?.claudeModelFamily;
  const model = ringLimit(reading.modelWindow, family ? familyName(family) : "Model");
  const account = ringLimit(reading.accountWindow, name);
  if (!account && !model) return ringReading(ringLimit(reading.window, name), null);
  return ringReading(account, model);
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
