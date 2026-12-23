import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import type {
  InstallationSettings,
  InstallationSettingsSnapshot,
  InstallationSettingsUpdate,
} from "@getpaseo/protocol/installation-settings";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/contexts/toast-context";
import {
  confirmAutomaticPrimary,
  usePrimaryConnection,
} from "@/execution-installation/primary-connection";
import { useInstallationSettings } from "@/execution-installation/settings";
import { SettingsRow, SettingsSection } from "@/components/settings";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { toErrorMessage } from "@/utils/error-messages";
import type { ProviderAccount } from "./shared-providers-model";

/** The connection's name for display: its label, else its provider type. */
function connectionName(definition: InstallationProvider): string {
  return definition.policy.label ?? definition.providerType;
}

/**
 * On Host & Updates, only while the owner has pinned system threads to one connection: its name
 * and the way back to Automatic. Under Automatic there is nothing to decide, so nothing shows.
 */
export function PrimaryConnectionSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const { data } = useInstallationSettings();
  const { supported, primary, automatic, choose } = usePrimaryConnection();
  const [saving, setSaving] = useState(false);
  const switchToAutomatic = useCallback(async () => {
    setSaving(true);
    try {
      await confirmAutomaticPrimary({
        copy: {
          title: t("automaticPrimary.confirmTitle"),
          message: t("automaticPrimary.confirmMessage"),
          confirmLabel: t("automaticPrimary.use"),
          saved: t("automaticPrimary.saved"),
        },
        confirm: confirmDialog,
        choose,
        toast,
        describeError: toErrorMessage,
      });
    } finally {
      setSaving(false);
    }
  }, [choose, t, toast]);
  if (!supported || !automatic.supported || !primary) return null;
  const chosen = data?.settings?.providerDefinitions?.find(
    (definition) => definition.id === primary.providerId,
  );
  const name = chosen ? connectionName(chosen) : "A chosen connection";
  return (
    <SettingsSection title="System threads" testID="system-primary-connection">
      <View style={settingsStyles.card}>
        <SettingsRow
          label={t("automaticPrimary.title")}
          hint={`${name} runs system threads such as the Optimizer and Factory. Automatic picks the ready account with the most usage left.`}
        >
          <Button
            variant="outline"
            size="sm"
            onPress={switchToAutomatic}
            disabled={saving}
            testID="shared-providers-use-automatic"
          >
            {t("automaticPrimary.use")}
          </Button>
        </SettingsRow>
      </View>
    </SettingsSection>
  );
}

/**
 * The owner's switch for whether Automatic may run system threads on this connection. Off is
 * stored on every definition of the connection; on removes the key, since absent means it may.
 */
export function AutomaticEligibilityRow({
  account,
  snapshot,
  busy,
  save,
}: {
  account: ProviderAccount;
  snapshot: InstallationSettingsSnapshot & { settings: InstallationSettings };
  busy: boolean;
  save(update: InstallationSettingsUpdate): void;
}) {
  const { t } = useTranslation();
  const { automatic } = usePrimaryConnection();
  const eligible = account.definitions.every((entry) => entry.policy.automaticPrimary !== false);
  const toggle = useCallback(
    (value: boolean) => {
      const ids = new Set(account.definitions.map((entry) => entry.id));
      save({
        expectedRevision: snapshot.revision,
        settings: {
          providerDefinitions: snapshot.settings.providerDefinitions?.map((entry) => {
            if (!ids.has(entry.id)) return entry;
            const { automaticPrimary: _previous, ...policy } = entry.policy;
            return { ...entry, policy: value ? policy : { ...policy, automaticPrimary: false } };
          }),
        },
      });
    },
    [account.definitions, snapshot, save],
  );
  if (!automatic.supported) return null;
  return (
    <View style={settingsStyles.card}>
      <View style={[settingsStyles.row, styles.eligible]}>
        <View style={settingsStyles.rowContent}>
          <Text style={settingsStyles.rowTitle}>{t("automaticPrimary.eligible")}</Text>
        </View>
        <Switch
          value={eligible}
          onValueChange={toggle}
          disabled={busy}
          accessibilityLabel={t("automaticPrimary.eligible")}
          testID={`provider-automatic-eligible-${account.id}`}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  eligible: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
}));
