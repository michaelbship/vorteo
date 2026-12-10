import { lstat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  ACCOUNT_ORDER_VERSION,
  AccountOrderSchema,
  AccountOrderWireSchema,
  parseAccountOrder,
  type AccountOrder,
  type AccountOrderState,
  type AccountOrderWire,
} from "@getpaseo/protocol/account-order";
import { writeJsonFileAtomic } from "../../atomic-file.js";
import { readBoundedRegularFile } from "../../bounded-file-read.js";

/**
 * Where the owner's account order lives: beside config.json, never inside it. A daemon from
 * before the order validates config.json strictly and would refuse to start with an unknown key;
 * it never reads this file, so a rollback needs no preparation. See
 * packages/protocol/src/account-order.ts.
 */
export const ACCOUNT_ORDER_FILE = "account-order.json";

/** Far larger than a real order (64 rows); a bigger file is refused rather than read. */
const MAX_FILE_BYTES = 64 * 1024;

/** The file: the order and a revision that increases with every write. */
const StoredFileSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    order: AccountOrderWireSchema.nullable(),
  })
  .passthrough();

export type AccountOrderProblem = "unsupported-version" | "invalid-order" | "unreadable-file";

/** What the file says now. Only `stored` moves threads; the other two leave every thread put. */
export type AccountOrderReading =
  | { readonly kind: "none" }
  | { readonly kind: "cleared"; readonly revision: number }
  | { readonly kind: "stored"; readonly revision: number; readonly order: AccountOrder }
  | {
      readonly kind: "unusable";
      readonly problem: AccountOrderProblem;
      /** The stored revision when the file could be read, so the owner can replace the order. */
      readonly revision: number | null;
      readonly order: AccountOrderWire | null;
    };

export class AccountOrderStoreError extends Error {
  constructor(
    readonly code: "conflict" | "invalid" | "unsupported" | "forbidden",
    message: string,
  ) {
    super(message);
    this.name = "AccountOrderStoreError";
  }
}

export interface AccountOrderStoreOptions {
  paseoHome: string;
  /**
   * Whether this daemon can spend limit resets on its own. Until it can, an order that sets any
   * reset to `use` is refused before anything is written.
   */
  spendsResets?: boolean;
}

/** Reads and writes the order file. Writes are serialized and refuse a stale revision. */
export class AccountOrderStore {
  private writes: Promise<unknown> = Promise.resolve();
  private readonly file: string;
  private readonly spendsResets: boolean;

  constructor(options: AccountOrderStoreOptions) {
    this.file = path.join(options.paseoHome, ACCOUNT_ORDER_FILE);
    this.spendsResets = options.spendsResets ?? false;
  }

  async read(): Promise<AccountOrderReading> {
    const read = await readBoundedRegularFile(this.file, MAX_FILE_BYTES);
    if (!read) return (await this.exists()) ? unusable("unreadable-file", null, null) : NONE;
    let json: unknown;
    try {
      json = JSON.parse(read.text);
    } catch {
      return unusable("unreadable-file", null, null);
    }
    const stored = StoredFileSchema.safeParse(json);
    if (!stored.success) return unusable("unreadable-file", null, null);
    const { revision, order } = stored.data;
    if (order === null) return { kind: "cleared", revision };
    if (order.version !== ACCOUNT_ORDER_VERSION)
      return unusable("unsupported-version", revision, order);
    const parsed = AccountOrderSchema.safeParse(order);
    return parsed.success
      ? { kind: "stored", revision, order: parsed.data }
      : unusable("invalid-order", revision, order);
  }

  /**
   * Replaces or clears the order. `expectedRevision` must match the revision the caller read.
   * Clearing retains a revision so a later order cannot reuse a stale revision.
   */
  write(input: { order: unknown; expectedRevision: number | null }): Promise<AccountOrderReading> {
    const next = this.writes.then(() => this.writeNow(input));
    this.writes = next.catch(() => undefined);
    return next;
  }

  private async writeNow(input: {
    order: unknown;
    expectedRevision: number | null;
  }): Promise<AccountOrderReading> {
    const order = input.order === null ? null : this.accept(input.order);
    const current = await this.read();
    const currentRevision = current.kind === "none" ? null : current.revision;
    if (currentRevision !== input.expectedRevision)
      throw new AccountOrderStoreError(
        "conflict",
        "The account order changed on another device. Reload it and try again.",
      );
    if (order === null && (current.kind === "none" || current.kind === "cleared")) return current;
    const revision = (currentRevision ?? 0) + 1;
    await writeJsonFileAtomic(this.file, { revision, order });
    return order === null ? { kind: "cleared", revision } : { kind: "stored", revision, order };
  }

  private accept(value: unknown): AccountOrder {
    let order: AccountOrder;
    try {
      order = parseAccountOrder(value);
    } catch (error) {
      throw new AccountOrderStoreError(
        "invalid",
        error instanceof Error ? error.message : String(error),
      );
    }
    if (!this.spendsResets && spendsAnyReset(order))
      throw new AccountOrderStoreError(
        "unsupported",
        "This Vorteo cannot spend limit resets on its own yet. Choose Ask me or Keep.",
      );
    return order;
  }

  private async exists(): Promise<boolean> {
    try {
      await lstat(this.file);
      return true;
    } catch {
      return false;
    }
  }
}

const NONE: AccountOrderReading = { kind: "none" };

function unusable(
  problem: AccountOrderProblem,
  revision: number | null,
  order: AccountOrderWire | null,
): AccountOrderReading {
  return { kind: "unusable", problem, revision, order };
}

function spendsAnyReset(order: AccountOrder): boolean {
  return order.rows.some((row) => Object.values(row.resets ?? {}).includes("use"));
}

/** The reading as the wire reports it. */
export function accountOrderState(reading: AccountOrderReading): AccountOrderState {
  switch (reading.kind) {
    case "none":
      return { order: null, revision: null, problem: null };
    case "cleared":
      return { order: null, revision: reading.revision, problem: null };
    case "stored":
      return { order: reading.order, revision: reading.revision, problem: null };
    case "unusable":
      return { order: reading.order, revision: reading.revision, problem: reading.problem };
  }
}
