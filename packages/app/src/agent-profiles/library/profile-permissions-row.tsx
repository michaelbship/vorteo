import { useMemo, type ReactElement } from "react";
import { Text, View } from "react-native";
import { Eye, Pencil, ShieldCheck, ShieldOff, ShieldQuestionMark } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { ProfilePermissionLevel } from "@getpaseo/protocol/profile-permission-level";
import { ComboboxItem } from "@/components/ui/combobox";
import { SelectField, type SelectFieldRenderOptionInput } from "@/components/ui/select-field";
import { settingsStyles } from "@/styles/settings";
import type { Theme } from "@/styles/theme";
import {
  PERMISSION_LEVEL_CHOICES,
  PERMISSION_LEVEL_WORDS,
  type PermissionRowState,
} from "./profile-permissions";

// The select shows only the level's name. Its description shows once, below the field, where the
// danger colour can reach it.
const LEVEL_DISPLAYS = Object.fromEntries(
  Object.entries(PERMISSION_LEVEL_WORDS).map(([level, words]) => [level, { label: words.label }]),
) as Record<ProfilePermissionLevel, { label: string }>;

const ICONS = {
  "read-only": withUnistyles(Eye),
  "ask-first": withUnistyles(ShieldQuestionMark),
  "accept-edits": withUnistyles(Pencil),
  auto: withUnistyles(ShieldCheck),
  "full-access": withUnistyles(ShieldOff),
};

const muted = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function PermissionOption({
  option,
  active,
  selected,
  onPress,
}: SelectFieldRenderOptionInput<ProfilePermissionLevel>) {
  const Icon = ICONS[option.value];
  const danger = option.value === "full-access";
  const icon = useMemo(() => <Icon size={16} uniProps={muted} />, [Icon]);
  const description = useMemo(
    () => <Text style={danger ? styles.danger : settingsStyles.rowHint}>{option.description}</Text>,
    [danger, option.description],
  );
  return (
    <ComboboxItem
      label={option.label}
      labelStyle={danger ? styles.danger : undefined}
      leadingSlot={icon}
      descriptionSlot={description}
      descriptionPlacement="below"
      active={active}
      selected={selected}
      onPress={onPress}
      accessibilityLabel={`${option.label}. ${option.description ?? ""}`}
      testID={option.testID}
    />
  );
}

function renderPermissionOption(props: SelectFieldRenderOptionInput<ProfilePermissionLevel>) {
  return <PermissionOption {...props} />;
}

export function ProfilePermissionsRow({
  state,
  onChange,
  disabled,
}: {
  state: PermissionRowState;
  onChange: (level: ProfilePermissionLevel) => void;
  disabled?: boolean;
}): ReactElement {
  const chosen = state.proposed ? undefined : state.level;
  const selected = chosen ? PERMISSION_LEVEL_WORDS[chosen] : null;
  const placeholder =
    state.proposed && state.level
      ? `Not set (tightest today: ${PERMISSION_LEVEL_WORDS[state.level].label})`
      : "Choose how freely it may act";
  const danger = chosen === "full-access";
  return (
    <View testID="profile-permissions-row">
      <SelectField
        label="Permissions"
        title="Permissions"
        value={chosen ?? null}
        selectedDisplay={chosen ? LEVEL_DISPLAYS[chosen] : null}
        options={PERMISSION_LEVEL_CHOICES}
        renderOption={renderPermissionOption}
        onChange={onChange}
        placeholder={placeholder}
        emptyText=""
        disabled={disabled}
        triggerTextStyle={danger ? styles.danger : undefined}
        triggerTestID="profile-permissions-level"
      />
      {selected ? (
        <Text style={danger ? styles.danger : settingsStyles.rowHint}>{selected.description}</Text>
      ) : null}
      {state.unknownLevel ? (
        <Text style={settingsStyles.rowError} testID="profile-permissions-unknown">
          This profile needs a newer Vorteo.
        </Text>
      ) : null}
      {state.proposed && state.linesDiffer ? (
        <Text style={settingsStyles.rowHint} testID="profile-permissions-differ">
          Your models use different permissions. Each keeps its own until you choose one level for
          the whole agent profile.
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  danger: { color: theme.colors.statusDanger },
}));
