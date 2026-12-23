import { useCallback, useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { InstallationEnvironment } from "@getpaseo/protocol/execution-installation";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import { SettingsDisclosure } from "@/components/settings/disclosure";
import { PaidUsageSettings } from "./paid-usage-settings";
import { SettingsGroup, SettingsRow, SettingsSwitch, SettingsSelect } from "@/components/settings";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { environmentLabel } from "./provider-connection-status";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { AccountOrderStatus } from "@getpaseo/protocol/account-order";
import {
  type UsageRolloverPatch,
  type UsageRolloverGatewayChoice,
  type InstallationSettings,
  type InstallationSettingsSnapshot,
  type InstallationSettingsUpdate,
} from "@getpaseo/protocol/installation-settings";
import { Button } from "@/components/ui/button";
import { FadeText } from "@/components/ui/fade-text";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SettingsExpansionHeader } from "@/components/settings/settings-expansion";
import { accountOrderSettingsReason } from "@/provider-usage/account-order-line";
import { useAccountOrderStatus } from "@/provider-usage/use-account-order";
import { settingsStyles } from "@/styles/settings";
import { moveAccount } from "./account-order-model";
import type {
  ProviderAccount,
  ProviderDetectionSource,
  ProviderFamily,
} from "./shared-providers-model";

/** A disclosure heading, not a setting of its own, so the settings search does not index it. */
const ADVANCED_LABEL = "Advanced";

/** Only the Claude order currently supplies per-account reasons. */
const MOVING_FAMILY = "claude";

/**
 * "When an account's plan runs out": one card with three plain rows. Pay to keep going, then
 * switch account, then switch model, with gateway spending under Advanced. An older coordinator
 * may support only some of them, so each row shows only where its setting exists.
 */
export function AccountOrderMovesCard({
  snapshot,
  definitions,
  environments,
  busy,
  save,
}: {
  snapshot: InstallationSettingsSnapshot;
  definitions: readonly InstallationProvider[];
  environments: readonly InstallationEnvironment[];
  busy: boolean;
  save(update: InstallationSettingsUpdate): void;
}) {
  const { t } = useTranslation();
  const moves = snapshot.settings?.accountOrderMoves;
  const choices = useMemo(
    () => [
      {
        value: "off" as const,
        label: t("settings.rollover.off"),
        testID: "settings-account-order-moves-off",
        disabled: busy,
      },
      {
        value: "on" as const,
        label: t("settings.rollover.on"),
        testID: "settings-account-order-moves-on",
        disabled: busy,
      },
    ],
    [busy, t],
  );
  const setEnabled = useCallback(
    (value: "on" | "off") => {
      if (!moves || busy) return;
      save({
        expectedRevision: snapshot.revision,
        settings: { accountOrderMoves: { ...moves, enabled: value === "on" } },
      });
    },
    [busy, moves, save, snapshot.revision],
  );
  const paid = (
    <PaidUsageSettings
      embedded
      snapshot={snapshot}
      definitions={definitions}
      environments={environments}
      busy={busy}
      save={save}
    />
  );
  if (!moves && !snapshot.settings?.paidUsage) return null;
  return (
    <SettingsGroup
      title={t("settings.rollover.title")}
      style={styles.movesCard}
      testID="settings-account-order-moves-card"
    >
      <View style={settingsStyles.card}>
        {paid}
        {moves ? (
          <View style={snapshot.settings?.paidUsage ? settingsStyles.rowBorder : undefined}>
            <SettingsRow
              label={t("settings.rollover.moves")}
              hint={t("settings.rollover.orderHint")}
            >
              <SegmentedControl
                size="sm"
                options={choices}
                value={moves.enabled ? "on" : "off"}
                onValueChange={setEnabled}
                accessibilityLabel={t("settings.rollover.moves")}
                testID="settings-account-order-moves"
              />
            </SettingsRow>
          </View>
        ) : null}
        {moves
          ? environments.map((environment) => (
              <DaemonChoices
                key={environment.serverId}
                environment={environment}
                showEnvironment={environments.length > 1}
                enabled={moves.enabled}
                busy={busy}
              />
            ))
          : null}
      </View>
    </SettingsGroup>
  );
}

function DaemonChoices({
  environment,
  showEnvironment,
  enabled,
  busy,
}: {
  environment: InstallationEnvironment;
  showEnvironment: boolean;
  enabled: boolean;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const { config, patchConfig } = useDaemonConfig(environment.serverId);
  const current = config?.usageRollover;
  const [lastUpdatedField, setLastUpdatedField] = useState<"nextModel" | "gateways">("gateways");
  // Gateway spending is rarely changed, so it waits under Advanced unless it is already in use.
  const [advanced, setAdvanced] = useState<boolean | null>(null);
  const toggleAdvanced = useCallback(
    () => setAdvanced((open) => !(open ?? current?.gateways === "profile")),
    [current?.gateways],
  );
  // Each control sends only its own field; the daemon merges it into its current choice, so
  // another screen's change to the other control is never overwritten.
  const { mutate, isPending, error } = useMutation({
    mutationFn: async (usageRollover: UsageRolloverPatch) => {
      const updated = await patchConfig({ usageRollover });
      if (!updated) throw new Error(t("settings.rollover.saveFailed"));
      return updated;
    },
  });
  const disabled = busy || isPending || !enabled;
  const isRoutedContainer = environment.kind !== "host";
  const changeModel = useCallback(
    (nextModel: boolean) => {
      if (current && !disabled) {
        setLastUpdatedField("nextModel");
        mutate({ nextModel });
      }
    },
    [current, disabled, mutate],
  );
  const changeGateway = useCallback(
    (gateways: UsageRolloverGatewayChoice) => {
      if (current?.nextModel && !disabled && !isRoutedContainer) {
        setLastUpdatedField("gateways");
        mutate({ gateways });
      }
    },
    [current, disabled, isRoutedContainer, mutate],
  );
  const options = useMemo(
    () => [
      { value: "never" as const, label: t("settings.rollover.never") },
      { value: "profile" as const, label: t("settings.rollover.listed") },
    ],
    [t],
  );
  // COMPAT(usageRollover): older daemons omit the key. Each supporting daemon owns its choice.
  if (!current) return null;
  return (
    <View style={settingsStyles.rowBorder}>
      {showEnvironment ? (
        <View style={settingsStyles.row}>
          <Text style={settingsStyles.rowTitle}>{environmentLabel(environment)}</Text>
        </View>
      ) : null}
      <SettingsSwitch
        label={t("settings.rollover.next")}
        hint={enabled ? t("settings.rollover.nextHint") : t("settings.rollover.disabled")}
        value={current.nextModel}
        disabled={disabled}
        onValueChange={changeModel}
        testID="usage-rollover-next"
        error={lastUpdatedField === "nextModel" ? error?.message : undefined}
      />
      <SettingsDisclosure
        label={ADVANCED_LABEL}
        expanded={advanced ?? current.gateways === "profile"}
        onToggle={toggleAdvanced}
        testID="usage-rollover-advanced"
      >
        <SettingsSelect
          label={t("settings.rollover.gateways")}
          hint={
            isRoutedContainer
              ? "Changing gateway moves requires a direct Host connection."
              : undefined
          }
          options={options}
          value={current.gateways}
          disabled={disabled || !current.nextModel || isRoutedContainer}
          onValueChange={changeGateway}
          testID="usage-rollover-gateways"
          error={lastUpdatedField === "gateways" ? error?.message : undefined}
        />
      </SettingsDisclosure>
    </View>
  );
}

/**
 * A family's account order inside its provider drill-in. The order is the one the account picker
 * shows; there is no second list. While installation-wide rollover moves are on, each account says
 * why threads do not move onto it, when something the owner can change stops them.
 */
export function AccountOrderSettings({
  family,
  snapshot,
  hostId,
  detection = [],
  busy,
  save,
}: {
  family: ProviderFamily;
  snapshot: InstallationSettingsSnapshot & { settings: InstallationSettings };
  /** The Host environment, whose daemon reports what its move rule sees. */
  hostId: string | null;
  /** Host snapshots so reordering follows the same visible accounts as Settings. */
  detection?: readonly ProviderDetectionSource[];
  busy: boolean;
  save(update: InstallationSettingsUpdate): void;
}) {
  const moves = snapshot.settings.accountOrderMoves;
  const movesHere = family.id === MOVING_FAMILY && moves !== undefined;
  const movesOn = movesHere && moves?.enabled === true;
  // Read only while moves are on: the reasons explain nothing while they are off.
  const statusHost = movesOn ? hostId : null;
  const { status } = useAccountOrderStatus(statusHost);
  const move = useCallback(
    (accountId: string, offset: -1 | 1) => {
      const providerDefinitions = moveAccount(
        snapshot.settings.providerDefinitions ?? [],
        family.id,
        accountId,
        offset,
        detection,
      );
      if (providerDefinitions)
        save({
          expectedRevision: snapshot.revision,
          settings: { providerDefinitions },
        });
    },
    [detection, family.id, save, snapshot],
  );
  if (family.accounts.length < 2) return null;
  return (
    <View testID={`settings-account-order-${family.id}`}>
      <SettingsExpansionHeader
        title="Order"
        info="The account picker lists these accounts in this order."
        testID={`settings-account-order-header-${family.id}`}
      />
      {family.accounts.map((account, index) => (
        <OrderRow
          key={account.id}
          account={account}
          place={index}
          last={index === family.accounts.length - 1}
          busy={busy}
          onMove={move}
          reason={movesOn ? reasonFor(account, hostId, status) : null}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  movesCard: {
    marginBottom: theme.spacing[4],
  },
}));

function reasonFor(
  account: ProviderAccount,
  hostId: string | null,
  status: AccountOrderStatus | null,
): string | null {
  const definition = account.definitions.find((entry) => !entry.removed);
  const localId = hostId ? definition?.bindings[hostId] : undefined;
  return accountOrderSettingsReason({
    setupToken: definition?.accountSetup?.provider === "claude" && !definition.accountSetup.signIn,
    row: localId ? status?.rows.find((row) => row.providerId === localId) : undefined,
  });
}

function OrderRow({
  account,
  place,
  last,
  busy,
  onMove,
  reason,
}: {
  account: ProviderAccount;
  place: number;
  last: boolean;
  busy: boolean;
  onMove(accountId: string, offset: -1 | 1): void;
  reason: string | null;
}) {
  const up = useCallback(() => onMove(account.id, -1), [onMove, account.id]);
  const down = useCallback(() => onMove(account.id, 1), [onMove, account.id]);
  return (
    <View
      style={[settingsStyles.row, settingsStyles.rowBorder]}
      testID={`settings-account-order-row-${account.id}`}
    >
      <View style={settingsStyles.rowContent}>
        <FadeText style={settingsStyles.rowTitle}>{`${place + 1}. ${account.name}`}</FadeText>
        {reason ? (
          <Text
            style={settingsStyles.rowHint}
            testID={`settings-account-order-reason-${account.id}`}
          >
            {reason}
          </Text>
        ) : null}
      </View>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy || place === 0}
        onPress={up}
        accessibilityLabel={`Move ${account.name} up`}
        testID={`settings-account-order-up-${account.id}`}
      >
        ↑
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy || last}
        onPress={down}
        accessibilityLabel={`Move ${account.name} down`}
        testID={`settings-account-order-down-${account.id}`}
      >
        ↓
      </Button>
    </View>
  );
}
