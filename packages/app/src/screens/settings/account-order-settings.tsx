import { useCallback } from "react";
import { Text, View } from "react-native";
import type { AccountOrderStatus } from "@getpaseo/protocol/account-order";
import {
  UNSET_ACCOUNT_ORDER_MOVES,
  type InstallationSettings,
  type InstallationSettingsSnapshot,
  type InstallationSettingsUpdate,
} from "@getpaseo/protocol/installation-settings";
import { Button } from "@/components/ui/button";
import { FadeText } from "@/components/ui/fade-text";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SettingsExpansionHeader } from "@/components/settings/settings-expansion";
import {
  accountOrderSettingsReason,
  needsSecondAccount,
} from "@/provider-usage/account-order-line";
import { useAccountOrderStatus } from "@/provider-usage/use-account-order";
import { settingsStyles } from "@/styles/settings";
import { moveAccount } from "./account-order-model";
import type {
  ProviderAccount,
  ProviderDetectionSource,
  ProviderFamily,
} from "./shared-providers-model";

/**
 * The mover follows the order only between Claude web sign-ins for now.
 * KNOWN-LIMITATION(account-order-moves-claude-card): "Move threads in this order" appears only in
 * the Claude family's card, though it is an installation-wide setting; accepted because only
 * Claude accounts move; to close: show it once beside the family list when other families can
 * move.
 */
const MOVING_FAMILY = "claude";

const ENABLED_OPTIONS = [
  {
    value: "off" as const,
    label: "Off",
    testID: "settings-account-order-moves-off",
  },
  {
    value: "on" as const,
    label: "Move in order",
    testID: "settings-account-order-moves-on",
  },
];

/**
 * A family's account order, with the switch that lets threads move along it. The order is the
 * one the account picker shows; there is no second list. While moves are on, each account says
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
  // A stored end-of-order choice is kept as it is; only the switch changes. The coordinator
  // stores each account's place on every save, whichever client sent the order.
  const setEnabled = useCallback(
    (value: "on" | "off") =>
      save({
        expectedRevision: snapshot.revision,
        settings: {
          accountOrderMoves: { ...(moves ?? UNSET_ACCOUNT_ORDER_MOVES), enabled: value === "on" },
        },
      }),
    [moves, save, snapshot.revision],
  );
  if (family.accounts.length < 2 && !movesHere) return null;
  const hint = movesHint(movesOn, needsSecondAccount(status, family.accounts.length));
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
      {movesHere && moves ? (
        <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>Move threads in this order</Text>
            <Text style={settingsStyles.rowHint} testID="settings-account-order-moves-hint">
              {hint}
            </Text>
          </View>
          <SegmentedControl
            size="sm"
            options={ENABLED_OPTIONS}
            value={moves.enabled ? "on" : "off"}
            onValueChange={setEnabled}
            accessibilityLabel="Move threads in this order"
            testID="settings-account-order-moves"
          />
        </View>
      ) : null}
    </View>
  );
}

function movesHint(movesOn: boolean, needsSecond: boolean): string {
  if (!movesOn) return "Off: threads stay on their account when it runs low.";
  if (needsSecond)
    return "Needs a second Claude account. Until then threads wait when their account runs out.";
  return "When an account has 1% or less left, its threads move to the next account here with usage left, between turns.";
}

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
