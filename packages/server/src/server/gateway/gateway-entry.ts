import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { MutableDaemonConfig, MutableDaemonConfigPatch } from "@getpaseo/protocol/messages";

/** Where a daemon keeps its gateway accounts' own Claude folders, one per account id. */
export function gatewayAccountsDirectory(daemonHome: string): string {
  return path.join(daemonHome, "gateway-accounts");
}

/** Settings that only the daemon's own gateway operations may write. */
const GATEWAY_LOCATION = ["ANTHROPIC_BASE_URL", "CLAUDE_CONFIG_DIR"] as const;

/** A field of a settings object whose schema passes unknown fields through. */
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}

/**
 * Refuses a client's settings write that adds, changes or removes an account's gateway mark, or
 * changes a gateway account's address, Claude folder, base or command. This keeps an account and
 * its key in step. It is not a boundary for the key: any client that can write settings can also
 * start a gateway thread, and proxy or TLS variables are not checked here.
 */
export function assertClientGatewayEdits(
  current: MutableDaemonConfig["providers"],
  edits: MutableDaemonConfigPatch["providers"],
): void {
  for (const [accountId, edit] of Object.entries(edits ?? {})) {
    const existing = Object.hasOwn(current, accountId) ? current[accountId] : undefined;
    if (
      Object.hasOwn(edit, "gateway") &&
      !isDeepStrictEqual(field(edit, "gateway"), field(existing, "gateway"))
    ) {
      throw new Error("A model gateway account is added or removed only through its own settings.");
    }
    if (field(existing, "gateway") === undefined) continue;
    for (const name of ["extends", "command"] as const) {
      if (
        Object.hasOwn(edit, name) &&
        !isDeepStrictEqual(field(edit, name), field(existing, name))
      ) {
        throw new Error(
          "A model gateway account's base and command change only through its own settings.",
        );
      }
    }
    const env = field(edit, "env");
    if (env === undefined) continue;
    for (const name of GATEWAY_LOCATION) {
      if (field(env, name) !== field(field(existing, "env"), name)) {
        throw new Error(
          "A model gateway's address and folder change only through its own settings.",
        );
      }
    }
  }
}
