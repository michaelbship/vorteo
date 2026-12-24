import equal from "fast-deep-equal";
import { useSyncExternalStore } from "react";
import { Text } from "react-native";
import type { AgentProfile } from "@getpaseo/protocol/agent-profile";
import { SettingsAdvancedGroup } from "@/components/settings/advanced-group";
import { settingsStyles } from "@/styles/settings";
import {
  openAgentProfileForm,
  type AgentProfileFormModel,
  type AgentProfileFormState,
} from "../internal/profile-form-model";
import {
  TextField,
  HostAvailabilityField,
  isTurnedOffForHost,
} from "../settings/agent-profile-form";
import { AgentProfileSkillsRow } from "../settings/agent-profile-skills-row";
import { AgentProfileAppearanceField } from "../settings/agent-profile-appearance-field";

export type ProfileDetailFields = Pick<
  AgentProfile,
  "nickname" | "icon" | "color" | "notes" | "instructions" | "skillPolicy" | "excludedEnvironments"
>;

const TEXT_FIELDS = ["nickname", "icon", "color", "notes", "instructions"] as const;

/** The detail fields of one saved profile, opened for editing in line with the rest of the page. */
export interface ProfileDetailsForm {
  /** Changes whenever the form is reopened, so its text inputs remount with the saved values. */
  id: number;
  base: AgentProfile | undefined;
  model: AgentProfileFormModel;
  initial: AgentProfileFormState;
}

let nextFormId = 0;

export function openProfileDetails(
  base: AgentProfile | undefined,
  profile: AgentProfile,
): ProfileDetailsForm {
  const model = openAgentProfileForm({ mode: "edit", profile });
  return { id: nextFormId++, base, model, initial: model.getState() };
}

/**
 * The draft's fields with the form's detail edits applied. Only fields that differ from the
 * opened profile are kept, so a value changed and changed back writes nothing. Model settings
 * and legacy sharing rules never pass through this form.
 */
export function withDetailEdits<T extends Partial<ProfileDetailFields>>(
  fields: T,
  form: ProfileDetailsForm,
): T {
  const state = form.model.getState();
  const { initial } = form;
  const next: Partial<ProfileDetailFields> = { ...fields };
  for (const field of TEXT_FIELDS) {
    if (state[field] === initial[field]) delete next[field];
    else next[field] = state[field].trim() || undefined;
  }
  if (equal(state.skillPolicy, initial.skillPolicy)) delete next.skillPolicy;
  else next.skillPolicy = state.skillPolicy;
  if (equal(state.excludedEnvironments, initial.excludedEnvironments))
    delete next.excludedEnvironments;
  else next.excludedEnvironments = state.excludedEnvironments;
  return next as T;
}

/** Icon, nickname, guidance and skills as ordinary sections of the profile page. */
export function ProfileDetailsSections({
  serverId,
  provider,
  form,
  disabled,
}: {
  serverId: string;
  /** The first model's account type; skills are listed for it. */
  provider: string;
  form: ProfileDetailsForm;
  disabled: boolean;
}) {
  const { model } = form;
  const state = useSyncExternalStore(model.subscribe, model.getState);
  return (
    <>
      <AgentProfileAppearanceField
        label="Icon"
        icon={state.icon}
        color={state.color}
        onChange={model.setAppearance}
        disabled={disabled}
      />
      <TextField
        label="Nickname"
        value={state.nickname}
        onChange={model.setNickname}
        disabled={disabled}
      />
      <TextField
        label="When to use"
        value={state.notes}
        onChange={model.setNotes}
        multiline
        disabled={disabled}
      />
      <TextField
        label="Launch instructions"
        value={state.instructions}
        onChange={model.setInstructions}
        multiline
        disabled={disabled}
      />
      {provider ? (
        <AgentProfileSkillsRow
          serverId={serverId}
          provider={provider}
          value={state.skillPolicy}
          onChange={model.setSkillPolicy}
        />
      ) : null}
    </>
  );
}

/** Shown only for a profile an older version turned off for the Host, so it can be brought back. */
export function ProfileAvailabilitySection({ form }: { form: ProfileDetailsForm }) {
  const { model } = form;
  const state = useSyncExternalStore(model.subscribe, model.getState);
  if (!isTurnedOffForHost(state)) return null;
  return (
    <SettingsAdvancedGroup testID="flow-details-advanced">
      <Text style={settingsStyles.sectionHeaderTitle} accessibilityRole="header">
        Availability
      </Text>
      <HostAvailabilityField state={state} model={model} />
    </SettingsAdvancedGroup>
  );
}
