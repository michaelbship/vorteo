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
  /** The conversation's own settings, captioned in place of a profile name when it has none. */
  configuration?: {
    model?: string | null;
    mode?: string | null;
    /** A saved profile with the same settings. It is named, never attached. */
    matchingProfileName?: string | null;
  };
  /** The thread's model, so a model's own limit (Claude's "Weekly · Fable") reads as that model's. */
  currentModel?: string | null;
  /** The model or level is a default nothing recorded, so the caption marks it. */
  modelIsDefault?: boolean;
  reasoningIsDefault?: boolean;
  /** Overrides PROFILE_CAPTION, the order of a profile-attached thread's caption. */
  profileCaption?: ProfileCaptionOrder;
}
const emptyLabel = "Choose profile";

/**
 * A thread with a profile attached leads with its model and level ("Opus 5.5 · High · Deep
 * work"), or, as before, with the account and profile ("Personal Deep work · High"). One switch,
 * so the owner can choose between them.
 */
export type ProfileCaptionOrder = "model-first" | "profile-first";
export const PROFILE_CAPTION: ProfileCaptionOrder = "model-first";
export function selectedPresetPresentation(input: SelectionInput) {
  const fullName = input.selectedProfileName ?? input.selected?.name ?? emptyLabel;
  const definition = input.definitions?.find((row) => row.id === input.selectedProfileId);
  const profileLabel =
    input.compactName !== false && input.selectedProfileId
      ? presetNickname({ name: fullName, nickname: definition?.nickname })
      : fullName;
  const providerId = input.currentProvider ?? input.selected?.provider ?? definition?.provider;
  const account = selectedAccountCaption(input, providerId);
  const resetLabel = selectedResetLabel(input, providerId);
  const conversation = conversationCaptions(input);
  const captions =
    conversation ??
    profileCaptions(
      input,
      fullName,
      profileCaptionParts(input, account ? `${account.caption} ${profileLabel}` : profileLabel, {
        profileLabel,
        resetLabel,
      }),
    );
  const { triggerLabel } = captions;
  const reading = quotaReading(input.view, providerId, input.now, {
    model: selectedModel(input, definition),
  });
  const { statusLabel } = reading;
  const ring = presetRing(reading, account);
  const showWarning = Boolean(input.selectedProfileId) && Boolean(reading.authRecovery);
  const showRing = Boolean(input.selectedProfileId) && Boolean(reading.window);
  let { accessibilityLabel } = captions;
  if (account) accessibilityLabel += `, account ${account.name}`;
  if (resetLabel) accessibilityLabel += `, ${resetLabel} available`;
  if (showWarning) accessibilityLabel += ", account disconnected, open profiles to reconnect";
  if (showRing) accessibilityLabel += ringSpokenLabel(ring, statusLabel);
  return {
    triggerLabel,
    /** The caption lists a conversation's settings, which need more room than a profile name. */
    describesConversation: conversation !== null,
    showWarning,
    showRing,
    /** The number in the ring. */
    remaining: ring.value,
    ring,
    statusLabel,
    accessibilityLabel,
  };
}

/** The thread's model, else the conversation's configured model, else the profile's. */
function selectedModel(input: SelectionInput, definition: AgentProfile | undefined) {
  return input.currentModel ?? input.configuration?.model ?? definition?.model;
}

function ringLimit(window: ProviderUsageWindow | null, name: string): RingLimit | null {
  if (!window || window.remainingPct === undefined || window.remainingPct === null) return null;
  return { name, remaining: window.remainingPct, resetsAt: window.resetsAt };
}

/** The account's own limit and, when the thread's model has one, the model's own limit beside it. */
function presetRing(
  reading: ReturnType<typeof quotaReading>,
  caption: { name: string } | null,
): RingReading {
  const name = caption?.name ?? "Account";
  const family = reading.modelWindow?.claudeModelFamily;
  const model = ringLimit(reading.modelWindow, family ? familyName(family) : "Model");
  // Without an account-wide reading, the thread's model shows alone, or "?" without its own
  // limit; another model's limit is never shown as the account's.
  return ringReading(ringLimit(reading.accountWindow, name), model);
}

function selectedAccountCaption(input: SelectionInput, providerId: string | undefined) {
  return input.selectedProfileId ? accountCaption(input, providerId) : null;
}

function accountCaption(input: SelectionInput, providerId: string | undefined) {
  const name = input.entries?.find((entry) => entry.provider === providerId)?.label;
  if (!name) return null;
  const numberedCodex = name.match(/^Codex\s+(\d+)\b/i);
  const caption = numberedCodex ? `C${numberedCodex[1]}` : name;
  return { name, caption };
}

type CaptionPart = string | null | undefined;
const joined = (parts: CaptionPart[], separator: string) => parts.filter(Boolean).join(separator);
const prefixed = (prefix: string, value: CaptionPart) => (value ? `${prefix} ${value}` : null);

function profileCaptions(input: SelectionInput, fullName: string, parts: CaptionPart[]) {
  const triggerLabel = joined(parts, " · ");
  const accessibilityLabel = input.selectedProfileId
    ? `Profile (${fullName}, ${triggerLabel})`
    : emptyLabel;
  return { triggerLabel, accessibilityLabel };
}

const markDefault = (label: CaptionPart, isDefault: boolean | undefined) =>
  label && isDefault ? `${label} (default)` : label;

/**
 * The profile caption's parts: the thread's model and level first when it reports a model (only
 * them on a phone), otherwise the account and profile as before.
 */
function profileCaptionParts(
  input: SelectionInput,
  accountAndProfile: string,
  { profileLabel, resetLabel }: { profileLabel: string; resetLabel: string | null },
): CaptionPart[] {
  const model = input.configuration?.model;
  const reasoning = selectedReasoningLabel(input);
  const modelFirst = (input.profileCaption ?? PROFILE_CAPTION) === "model-first";
  if (!modelFirst || !model || !input.selectedProfileId) {
    return [accountAndProfile, reasoning, resetLabel];
  }
  return input.compactName ? [model, reasoning] : [model, reasoning, profileLabel, resetLabel];
}

/**
 * A running conversation without a profile still has a model, reasoning level, permissions and
 * account. The model and level lead, marked when they are defaults nothing recorded; a phone
 * keeps only them. Before any of them is known, the account names the control.
 */
function conversationCaptions(input: SelectionInput) {
  if (input.selectedProfileId || input.selectedProfileName || input.selected) return null;
  const provider = input.currentProvider;
  if (!provider) return null;
  const { model, mode, matchingProfileName: match } = input.configuration ?? {};
  const account = accountCaption(input, provider) ?? { name: provider, caption: provider };
  const lead = [
    markDefault(model, input.modelIsDefault),
    markDefault(input.reasoningLabel, input.reasoningIsDefault),
  ];
  const rest = [mode, account.caption, prefixed("matches", match)];
  const short = input.compactName && lead.some(Boolean);
  const triggerLabel = joined(short ? lead : [...lead, ...rest], " · ");
  const settings = joined(
    [
      prefixed("model", lead[0]),
      prefixed("reasoning", lead[1]),
      prefixed("permissions", mode),
      prefixed("account", account.name),
      prefixed("matches profile", match),
    ],
    ", ",
  );
  return { triggerLabel, accessibilityLabel: `Current settings: ${settings}` };
}

function selectedReasoningLabel(input: SelectionInput) {
  return input.selectedProfileId ? input.reasoningLabel : null;
}

function selectedResetLabel(input: SelectionInput, providerId: string | undefined) {
  if (!input.selectedProfileId || !providerId) return null;
  const count = input.resetCounts?.get(providerId);
  return count ? resetCountLabel(count) : null;
}
