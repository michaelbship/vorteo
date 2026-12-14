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

/**
 * The stored setting. Missing (a fresh install, an upgrade): the default, per account by kind.
 * Unreadable (damaged, or written by a later version): Wait, so nothing goes past a plan by
 * itself, until the coordinator projects the owner's choice again.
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
