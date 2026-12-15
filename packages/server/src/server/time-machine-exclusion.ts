import { execFile } from "node:child_process";
import { promisify } from "node:util";

const TIME_MACHINE_EXCLUDE = "com.apple.metadata:com_apple_backup_excludeItem";
/** A hung `xattr` must not hold a caller's lock. */
const TIMEOUT_MS = 5_000;
// Binary plist holding "com.apple.backupd", byte for byte what `tmutil addexclusion` writes.
const TIME_MACHINE_EXCLUDE_VALUE =
  "62706c69737430305f1011636f6d2e6170706c652e6261636b75706408000000000000010100000000000000010000000000000000000000000000001c";

/**
 * Gives a folder Time Machine's sticky per-item exclusion, the one `tmutil addexclusion` writes,
 * unless it already carries it. Only that folder is marked, never through a link. Resolves
 * whether the folder carries the exclusion afterwards; always false off macOS.
 */
export async function keepOutOfTimeMachine(
  folder: string,
  platform = process.platform,
): Promise<boolean> {
  if (platform !== "darwin") return false;
  const run = promisify(execFile);
  try {
    await run("/usr/bin/xattr", ["-s", "-p", TIME_MACHINE_EXCLUDE, folder], {
      timeout: TIMEOUT_MS,
    });
    return true;
  } catch {
    // Not marked yet.
  }
  try {
    await run(
      "/usr/bin/xattr",
      ["-s", "-wx", TIME_MACHINE_EXCLUDE, TIME_MACHINE_EXCLUDE_VALUE, folder],
      { timeout: TIMEOUT_MS },
    );
    return true;
  } catch {
    return false;
  }
}
