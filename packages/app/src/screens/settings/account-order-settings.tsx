import { useCallback } from "react";
import { Text, View } from "react-native";
import type { AccountOrderAfterLastChoice } from "@getpaseo/protocol/account-order";
import {
  UNSET_ACCOUNT_ORDER_MOVES,
  type InstallationSettings,
  type InstallationSettingsSnapshot,
  type InstallationSettingsUpdate,
} from "@getpaseo/protocol/installation-settings";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SettingsExpansionHeader } from "@/components/settings/settings-expansion";
import { settingsStyles } from "@/styles/settings";
import { moveAccount } from "./account-order-model";
import type { ProviderAccount, ProviderFamily } from "./shared-providers-model";

/**
 * The mover follows the order only between direct Claude sign-ins for now.
 * KNOWN-LIMITATION(account-order-moves-claude-card): "Move in order" and the end-of-order choice
 * appear only in the Claude family's card, though they are installation-wide settings; accepted
 * because only Claude accounts move; to close: show them once beside the family list when other
 * families can move.
 */
const MOVING_FAMILY = "claude";

const ENABLED_OPTIONS = [
  { value: "off" as const, label: "Off", testID: "settings-account-order-moves-off" },
  { value: "on" as const, label: "Move in order", testID: "settings-account-order-moves-on" },
];
const AFTER_LAST_OPTIONS = [
  { value: "wait" as const, label: "Wait for a reset", testID: "settings-account-order-wait" },
  { value: "ask" as const, label: "Ask me", testID: "settings-account-order-ask" },
];

/**
 * A family's account order, with the switch that lets threads move along it. The order is the
 * one the account picker shows; there is no second list.
 */
export function AccountOrderSettings({
  family,
  snapshot,
  busy,
  save,
}: {
  family: ProviderFamily;
  snapshot: InstallationSettingsSnapshot & { settings: InstallationSettings };
  busy: boolean;
  save(update: InstallationSettingsUpdate): void;
}) {
  const moves = snapshot.settings.accountOrderMoves;
  const movesHere = family.id === MOVING_FAMILY && moves !== undefined;
  const move = useCallback(
    (accountId: string, offset: -1 | 1) => {
      const providerDefinitions = moveAccount(
        snapshot.settings.providerDefinitions ?? [],
        family.id,
        accountId,
        offset,
      );
      if (providerDefinitions)
        save({ expectedRevision: snapshot.revision, settings: { providerDefinitions } });
    },
    [family.id, save, snapshot],
  );
  const setMoves = useCallback(
    (change: Partial<NonNullable<InstallationSettings["accountOrderMoves"]>>) =>
      save({
        expectedRevision: snapshot.revision,
        settings: {
          accountOrderMoves: { ...(moves ?? UNSET_ACCOUNT_ORDER_MOVES), ...change },
        },
      }),
    [moves, save, snapshot.revision],
  );
  const setEnabled = useCallback(
    (value: "on" | "off") => setMoves({ enabled: value === "on" }),
    [setMoves],
  );
  const setAfterLast = useCallback(
    (afterLast: AccountOrderAfterLastChoice) => setMoves({ afterLast }),
    [setMoves],
  );
  if (family.accounts.length < 2 && !movesHere) return null;
  return (
    <View testID={`settings-account-order-${family.id}`}>
      <SettingsExpansionHeader
        title="Order"
        info={
          movesHere
            ? "The account picker lists these accounts in this order. With Move in order on, a thread whose account has 1% or less left moves to the next account here with room, between turns."
            : "The account picker lists these accounts in this order."
        }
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
        />
      ))}
      {movesHere && moves ? (
        <>
          <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>Move threads in this order</Text>
              <Text style={settingsStyles.rowHint}>
                Off: threads stay on their account when it runs low.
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
          <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>When every account is out</Text>
            </View>
            <SegmentedControl
              size="sm"
              options={AFTER_LAST_OPTIONS}
              value={moves.afterLast}
              onValueChange={setAfterLast}
              accessibilityLabel="When every account is out"
              testID="settings-account-order-after-last"
            />
          </View>
        </>
      ) : null}
    </View>
  );
}

function OrderRow({
  account,
  place,
  last,
  busy,
  onMove,
}: {
  account: ProviderAccount;
  place: number;
  last: boolean;
  busy: boolean;
  onMove(accountId: string, offset: -1 | 1): void;
}) {
  const up = useCallback(() => onMove(account.id, -1), [onMove, account.id]);
  const down = useCallback(() => onMove(account.id, 1), [onMove, account.id]);
  return (
    <View
      style={[settingsStyles.row, settingsStyles.rowBorder]}
      testID={`settings-account-order-row-${account.id}`}
    >
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle} numberOfLines={1}>
          {`${place + 1}. ${account.name}`}
        </Text>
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
