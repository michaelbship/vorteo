import { isDeepStrictEqual } from "node:util";
import type { MutableDaemonConfig, MutableDaemonConfigPatch } from "@getpaseo/protocol/messages";
import { UNSET_PAID_USAGE } from "@getpaseo/protocol/installation-settings";
import {
  InstallationSettingsAdmissionError,
  type InstallationSettingsAdmission,
} from "./admission.js";
import { localPaidUsage } from "./projection.js";

function pickPaidUsage(value: NonNullable<MutableDaemonConfig["paidUsage"]>) {
  return { mode: value.mode, accounts: { ...value.accounts } };
}

/** Whether the patch changes this daemon's copy of "When a plan runs out". */
export function changesPaidUsage(
  current: MutableDaemonConfig,
  patch: MutableDaemonConfigPatch,
): boolean {
  return (
    patch.paidUsage !== undefined &&
    !isDeepStrictEqual(
      pickPaidUsage(patch.paidUsage),
      pickPaidUsage(current.paidUsage ?? UNSET_PAID_USAGE),
    )
  );
}

/**
 * A standalone daemon stores its own choice. An installation daemon's copy only mirrors the
 * coordinator, so a change there must equal the coordinator's projected value for this server;
 * an older coordinator omits `paidUsage` and never projects it, so any change fails closed.
 */
export function assertPaidUsageProjection(input: {
  current: MutableDaemonConfig;
  patch: MutableDaemonConfigPatch;
  admission?: InstallationSettingsAdmission;
}): void {
  const { current, patch, admission } = input;
  if (!current.sharedProviderPreferences?.installation || !changesPaidUsage(current, patch)) return;
  if (
    !admission ||
    admission.settings.paidUsage === undefined ||
    !isDeepStrictEqual(
      pickPaidUsage(patch.paidUsage!),
      localPaidUsage(admission.settings, admission.serverId),
    )
  )
    throw new InstallationSettingsAdmissionError(
      "Change When a plan runs out in the installation's Settings, Accounts.",
    );
}
