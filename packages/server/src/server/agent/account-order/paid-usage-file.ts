import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  DaemonPaidUsageSchema,
  UNSET_PAID_USAGE,
  type DaemonPaidUsage,
} from "@getpaseo/protocol/installation-settings";
import { writePrivateFileAtomicSync } from "../../private-files.js";

/**
 * COMPAT(paidUsage): added 2026-12-11. The daemon's copy of "When a plan runs out" lives beside
 * config.json, never inside it: a daemon from before the setting validates config.json strictly
 * and would refuse to start with an unknown key. It never reads this file, so a rollback needs no
 * preparation, and the coordinator projects the setting again after an upgrade. (The same pattern
 * as account-order-moves.json, moves-file.ts.)
 */
export const PAID_USAGE_FILE = "paid-usage.json";

/** The stored setting, or the default (per account, by kind) when there is none or it is unreadable. */
export async function readPaidUsageFile(paseoHome: string): Promise<DaemonPaidUsage> {
  try {
    const parsed = DaemonPaidUsageSchema.safeParse(
      JSON.parse(await readFile(path.join(paseoHome, PAID_USAGE_FILE), "utf8")),
    );
    if (parsed.success) return parsed.data;
  } catch {
    // Missing or unreadable: the default applies until the coordinator projects the setting.
  }
  return structuredClone(UNSET_PAID_USAGE);
}

/** Written synchronously inside the config store's write, before the live config changes. */
export function writePaidUsageFile(paseoHome: string, paidUsage: DaemonPaidUsage): void {
  const valid = DaemonPaidUsageSchema.parse(paidUsage);
  writePrivateFileAtomicSync(
    path.join(paseoHome, PAID_USAGE_FILE),
    `${JSON.stringify({ mode: valid.mode, accounts: valid.accounts }, null, 2)}\n`,
  );
}
