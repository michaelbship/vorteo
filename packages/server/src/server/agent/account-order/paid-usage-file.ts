import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  DaemonPaidUsageSchema,
  UNSET_PAID_USAGE,
  type DaemonPaidUsage,
} from "@getpaseo/protocol/installation-settings";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { writePrivateFileAtomicSync } from "../../private-files.js";

/**
 * COMPAT(paidUsage): added 2026-12-11. The daemon's copy of "When a plan runs out" lives beside
 * config.json, never inside it: a daemon from before the setting validates config.json strictly
 * and would refuse to start with an unknown key. It never reads this file, so a rollback needs no
 * preparation, and the coordinator projects the setting again after an upgrade. (The same pattern
 * as account-order-moves.json, moves-file.ts.)
 */
export const PAID_USAGE_FILE = "paid-usage.json";

/**
 * The stored setting. Missing (a fresh install, an upgrade): the default, Wait (no account spends
 * prepaid credits or extra usage past its plan by itself). Unreadable (damaged, or written by a
 * later version): Wait, until the coordinator projects the owner's choice again.
 */
export async function readPaidUsageFile(
  paseoHome: string,
  warn?: (message: string) => void,
): Promise<DaemonPaidUsage> {
  const file = path.join(paseoHome, PAID_USAGE_FILE);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return structuredClone(UNSET_PAID_USAGE);
    return unreadablePaidUsage(file, error, warn);
  }
  try {
    const parsed = DaemonPaidUsageSchema.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data;
    return unreadablePaidUsage(file, parsed.error, warn);
  } catch (error) {
    return unreadablePaidUsage(file, error, warn);
  }
}

function unreadablePaidUsage(
  file: string,
  error: unknown,
  warn: ((message: string) => void) | undefined,
): DaemonPaidUsage {
  const cause = error instanceof Error ? error.name : "invalid";
  (warn ?? ((message: string) => process.stderr.write(`${message}\n`)))(
    `${file} could not be read (${cause}). "When a plan runs out" is treated as Wait until the coordinator sends the owner's choice again.`,
  );
  return { mode: "wait", accounts: {} };
}

/** Written synchronously inside the config store's write, before the live config changes. */
export function writePaidUsageFile(paseoHome: string, paidUsage: DaemonPaidUsage): void {
  const valid = DaemonPaidUsageSchema.parse(paidUsage);
  writePrivateFileAtomicSync(
    path.join(paseoHome, PAID_USAGE_FILE),
    `${JSON.stringify({ mode: valid.mode, accounts: valid.accounts }, null, 2)}\n`,
  );
}

/**
 * The setting a daemon starts with. A daemon under a coordinator starts on Wait until the
 * coordinator projects the owner's choice again in this run: an older coordinator that predates
 * `paidUsage` never projects it (and hides Settings controls), so Wait prevents unchosen accounts
 * from spending paid credits automatically without owner controls; a capable coordinator projects
 * the canonical setting on reconcile, and a stop between `config.json` and `paid-usage.json`
 * cannot pair old choices with new bindings. A daemon without a coordinator keeps its saved value.
 */
export function startupPaidUsage(
  saved: DaemonPaidUsage,
  managedByCoordinator: boolean,
): DaemonPaidUsage {
  return managedByCoordinator ? { mode: "wait", accounts: {} } : saved;
}

/** The saved setting as this daemon starts with it; see `startupPaidUsage`. */
export async function readStartupPaidUsage(
  paseoHome: string,
  config: Pick<MutableDaemonConfig, "sharedProviderPreferences">,
  warn?: (message: string) => void,
): Promise<DaemonPaidUsage> {
  return startupPaidUsage(
    await readPaidUsageFile(paseoHome, warn),
    Boolean(config.sharedProviderPreferences?.installation),
  );
}
