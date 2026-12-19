import { useCallback, useMemo, type ReactElement } from "react";
import { Text, View } from "react-native";
import type { ProfilePermissionLevel } from "@getpaseo/protocol/profile-permission-level";
import { SelectField } from "@/components/ui/select-field";
import { settingsStyles } from "@/styles/settings";
import {
  PERMISSION_LEVEL_CHOICES,
  PERMISSION_LEVEL_WORDS,
  type PermissionRowState,
} from "./profile-permissions";

/** One Permissions row for the whole agent profile, above its models. */
export function ProfilePermissionsRow(props: {
  state: PermissionRowState;
  onChange: (level: ProfilePermissionLevel) => void;
  disabled?: boolean;
}): ReactElement {
  const { state, onChange } = props;
  const chosen = state.proposed ? undefined : state.level;
  const selected = useMemo(
    () => (chosen ? { label: PERMISSION_LEVEL_WORDS[chosen] } : null),
    [chosen],
  );
  const placeholder =
    state.proposed && state.level
      ? `Not set (tightest today: ${PERMISSION_LEVEL_WORDS[state.level]})`
      : "Choose how freely it may act";
  const choose = useCallback((level: ProfilePermissionLevel) => onChange(level), [onChange]);
  return (
    <View testID="profile-permissions-row">
      <SelectField
        label="Permissions"
        value={chosen ?? null}
        selectedDisplay={selected}
        options={PERMISSION_LEVEL_CHOICES}
        onChange={choose}
        placeholder={placeholder}
        emptyText=""
        disabled={props.disabled}
        triggerTestID="profile-permissions-level"
      />
      {state.unknownLevel ? (
        <Text style={settingsStyles.rowError} testID="profile-permissions-unknown">
          This agent profile uses a permission level this version does not know.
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
