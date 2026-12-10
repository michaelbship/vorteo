import { createHash } from "node:crypto";

import type { HostKeyStore } from "../host-keys/host-key-store.js";
import type { GatewayClient, GatewayListResult } from "./gateway-client.js";

/** What identifies one gateway account to the source. */
export interface GatewayAccountRef {
  /** The account's provider id, which names its key. */
  id: string;
  /** Its ANTHROPIC_BASE_URL. */
  address: string;
  /** The owner's opt-in to send its key over plain http to another machine. */
  plainHttp: boolean;
}

export type GatewayFailure =
  | "unreachable"
  | "key_rejected"
  | "bad_answer"
  | "refused"
  | "key_missing"
  /** The host's key folder has the wrong owner or permissions; reported, never listed. */
  | "key_store_unusable";

export type GatewayAccountList =
  | { outcome: "ok"; models: string[] }
  | {
      outcome: GatewayFailure;
      /** The last list this gateway gave, kept through a bad minute. */
      lastModels: string[] | null;
    };

export interface GatewaySource {
  /** An account's list, from memory when recent enough. */
  list(account: GatewayAccountRef, options: { force: boolean }): Promise<GatewayAccountList>;
  forget(accountId: string): void;
}

/** How long a good list is reused when nobody asked for a refresh. */
export const GATEWAY_REUSE_MS = 10 * 60_000;
/** The least time between two requests for one account, whoever asks and whatever it answered. */
export const GATEWAY_MIN_INTERVAL_MS = 60_000;

interface AccountRecord {
  /** Address, opt-in and key digest the record was made for; any change starts a new record. */
  identity: string;
  at: number;
  result: GatewayListResult | null;
  lastModels: string[] | null;
  pending: Promise<GatewayAccountList> | null;
}

function view(record: AccountRecord, result: GatewayListResult): GatewayAccountList {
  return result.outcome === "ok"
    ? { outcome: "ok", models: result.models }
    : { outcome: result.outcome, lastModels: record.lastModels };
}

export function createGatewaySource(options: {
  client: GatewayClient;
  keys: Pick<HostKeyStore, "keyFor">;
  now?: () => number;
}): GatewaySource {
  const { client, keys } = options;
  const now = options.now ?? Date.now;
  const records = new Map<string, AccountRecord>();

  function recordFor(id: string, identity: string): AccountRecord {
    const held = records.get(id);
    if (held && held.identity === identity) return held;
    // A new key, address or opt-in starts afresh: a rejected key is not sent again, a new one is.
    const record: AccountRecord = {
      identity,
      at: Number.NEGATIVE_INFINITY,
      result: null,
      lastModels: held?.lastModels ?? null,
      pending: null,
    };
    records.set(id, record);
    return record;
  }

  async function ask(
    record: AccountRecord,
    address: string,
    key: string,
    plainHttp: boolean,
  ): Promise<GatewayAccountList> {
    let result: GatewayListResult;
    try {
      result = await client.listModels(address, key, { plainHttp });
    } catch {
      // A failed adapter may include request details in its exception.
      result = { outcome: "unreachable" };
    }
    record.at = now();
    record.result = result;
    if (result.outcome === "ok") record.lastModels = result.models;
    return view(record, result);
  }

  return {
    async list(account, { force }) {
      const found = await keys.keyFor(account.id, account.address);
      if (found.outcome !== "ok") {
        return { outcome: "key_missing", lastModels: records.get(account.id)?.lastModels ?? null };
      }
      const digest = createHash("sha256").update(found.key).digest("hex");
      const record = recordFor(account.id, `${found.address}\n${account.plainHttp}\n${digest}`);
      const held = record.result;
      if (held) {
        // The latch: a rejected key is never sent again; only a different key reopens it.
        if (held.outcome === "key_rejected") return view(record, held);
        const reuse = held.outcome === "ok" && !force ? GATEWAY_REUSE_MS : GATEWAY_MIN_INTERVAL_MS;
        if (now() - record.at < reuse) return view(record, held);
      }
      record.pending ??= ask(record, found.address, found.key, account.plainHttp).finally(() => {
        record.pending = null;
      });
      return record.pending;
    },

    forget(accountId) {
      records.delete(accountId);
    },
  };
}
