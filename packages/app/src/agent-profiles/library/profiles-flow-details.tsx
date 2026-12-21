import { useCallback, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { AgentProfile } from "@getpaseo/protocol/agent-profile";
import { SettingsAdvancedGroup } from "@/components/settings/advanced-group";
import { ActionFooter } from "@/components/ui/action-footer";
import { Button } from "@/components/ui/button";
import { settingsStyles } from "@/styles/settings";
import { openAgentProfileForm } from "../internal/profile-form-model";
import { TextField, AvailabilityField } from "../settings/agent-profile-form";
import { AgentProfileSkillsRow } from "../settings/agent-profile-skills-row";
import { AgentProfileAppearanceField } from "../settings/agent-profile-appearance-field";

type Details = Pick<
  AgentProfile,
  "nickname" | "icon" | "color" | "notes" | "instructions" | "skillPolicy" | "excludedEnvironments"
>;

/** Only copy fields edited here. Model settings and legacy sharing rules never pass through this form. */
export function ProfileDetails({
  serverId,
  profile,
  onDone,
  onCancel,
}: {
  serverId: string;
  profile: AgentProfile;
  onDone: (fields: Details) => void;
  onCancel: () => void;
}) {
  const [model] = useState(() => openAgentProfileForm({ mode: "edit", profile }));
  const [initial] = useState(model.getState);
  const state = useSyncExternalStore(model.subscribe, model.getState);
  const done = useCallback(() => {
    const edits: Details = {};
    for (const field of ["nickname", "icon", "color", "notes", "instructions"] as const) {
      if (state[field] !== initial[field]) edits[field] = state[field].trim() || undefined;
    }
    if (state.skillPolicy !== initial.skillPolicy) edits.skillPolicy = state.skillPolicy;
    if (state.excludedEnvironments !== initial.excludedEnvironments)
      edits.excludedEnvironments = state.excludedEnvironments;
    onDone(edits);
  }, [state, initial, onDone]);
  return (
    <View style={styles.body}>
      <Text style={settingsStyles.rowTitle} accessibilityRole="header">
        Agent profile details
      </Text>
      <AgentProfileAppearanceField
        label="Icon"
        icon={state.icon}
        color={state.color}
        onChange={model.setAppearance}
      />
      <TextField
        label="Nickname"
        value={state.nickname}
        onChange={model.setNickname}
        disabled={false}
      />
      <TextField
        label="When to use"
        value={state.notes}
        onChange={model.setNotes}
        multiline
        disabled={false}
      />
      <TextField
        label="Launch instructions"
        value={state.instructions}
        onChange={model.setInstructions}
        multiline
        disabled={false}
      />
      {profile.provider ? (
        <AgentProfileSkillsRow
          serverId={serverId}
          provider={profile.provider}
          value={state.skillPolicy}
          onChange={model.setSkillPolicy}
        />
      ) : null}
      {/* Profiles work in every environment; excluding one is rare, so it waits under Advanced. */}
      <SettingsAdvancedGroup testID="flow-details-advanced">
        <Text style={settingsStyles.sectionHeaderTitle} accessibilityRole="header">
          Availability
        </Text>
        <AvailabilityField kind="host" state={state} model={model} />
        <AvailabilityField kind="container" state={state} model={model} />
      </SettingsAdvancedGroup>
      <ActionFooter>
        <Button style={styles.touch} onPress={onCancel} variant="ghost">
          Cancel
        </Button>
        <Button style={styles.touch} onPress={done} testID="flow-details-done">
          Done
        </Button>
      </ActionFooter>
    </View>
  );
}
const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.spacing[4] },
  touch: { minHeight: 44 },
}));
