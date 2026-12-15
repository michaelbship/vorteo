import { isDeepStrictEqual } from "node:util";
import type { MutableDaemonConfig, MutableDaemonConfigPatch } from "@getpaseo/protocol/messages";
import { UNSET_ACCOUNT_ORDER_MOVES } from "@getpaseo/protocol/installation-settings";
import {
  InstallationSettingsAdmissionError,
  type InstallationSettingsAdmission,
} from "./admission.js";

function pickMoves(value: NonNullable<MutableDaemonConfig["accountOrderMoves"]>) {
  return { enabled: value.enabled, afterLast: value.afterLast };
}

/** Whether the patch changes this daemon's copy of the "Move threads in this order" switch. */
export function changesAccountOrderMoves(
  current: MutableDaemonConfig,
  patch: MutableDaemonConfigPatch,
): boolean {
  return (
    patch.accountOrderMoves !== undefined &&
    !isDeepStrictEqual(
      pickMoves(patch.accountOrderMoves),
      pickMoves(current.accountOrderMoves ?? UNSET_ACCOUNT_ORDER_MOVES),
    )
  );
}

/**
 * A standalone daemon stores its own choice. An installation daemon's copy only mirrors the
 * coordinator, so a change there must equal the coordinator's current value; threads never move
 * on a value the coordinator does not hold.
 */
export function assertAccountOrderMovesProjection(input: {
  current: MutableDaemonConfig;
  patch: MutableDaemonConfigPatch;
  admission?: InstallationSettingsAdmission;
}): void {
  const { current, patch, admission } = input;
  if (!current.sharedProviderPreferences?.installation || !changesAccountOrderMoves(current, patch))
    return;
  if (
    !admission ||
    !isDeepStrictEqual(
      pickMoves(patch.accountOrderMoves!),
      admission.settings.accountOrderMoves ?? UNSET_ACCOUNT_ORDER_MOVES,
    )
  )
    throw new InstallationSettingsAdmissionError(
      "Change Move threads in this order in the installation's Settings, Accounts.",
    );
}
