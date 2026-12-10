import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { attachHostKeyCleanup } from "./host-key-cleanup.js";
import { createHostKeyStore, hostKeyDirectory, type HostKeyStore } from "./host-key-store.js";

const KEY = `sk-synthetic-${"k".repeat(32)}`;
const ACCOUNT = "gateway-acme";
const ADDRESS = "https://gw.example.test";

type Providers = Record<string, { removed?: boolean }>;

let home: string;
let elsewhere: string;

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "host-keys-"));
  elsewhere = mkdtempSync(path.join(tmpdir(), "host-keys-elsewhere-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(elsewhere, { recursive: true, force: true });
});

function store(): HostKeyStore {
  return createHostKeyStore(home, { platform: "linux", excludeFromBackups: async () => true });
}

/** A settings store fake: `read` returns the settings now; `fire` sends a change. */
function settings(initial: Providers) {
  let providers = initial;
  let reads = 0;
  let listener: ((config: { providers: Providers }) => void) | undefined;
  return {
    set(next: Providers) {
      providers = next;
    },
    fire(config: { providers: Providers }) {
      listener?.(config);
    },
    reads: () => reads,
    port: {
      get: () => {
        reads += 1;
        return { providers } as never;
      },
      onChange: (next: (config: { providers: Providers }) => void) => {
        listener = next;
        return () => {};
      },
    },
  };
}

describe("host key store", () => {
  test("hands a key only to the address it was saved for, from owner-only files", async () => {
    const keys = store();
    await keys.save(ACCOUNT, { address: `${ADDRESS}/`, key: KEY });

    expect(await keys.keyFor(ACCOUNT, "https://GW.example.test")).toEqual({
      outcome: "ok",
      key: KEY,
      address: ADDRESS,
    });
    // A scheme downgrade, another host and another path are all a different address.
    for (const other of ["http://gw.example.test", "https://other.test", `${ADDRESS}/v2`]) {
      expect(await keys.keyFor(ACCOUNT, other)).toEqual({ outcome: "address_changed" });
    }
    expect(await keys.keyFor("gateway-other", ADDRESS)).toEqual({ outcome: "missing" });

    const directory = hostKeyDirectory(home);
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(directory, `${ACCOUNT}.json`)).mode & 0o777).toBe(0o600);
  });

  test("refuses a key with control or other non-printable characters, which would reach an error message", async () => {
    await expect(
      store().save(ACCOUNT, { address: ADDRESS, key: "sk-synthétique" }),
    ).rejects.toThrow(/control/);
    await expect(
      store().save(ACCOUNT, { address: ADDRESS, key: "sk-\u0000synthetic" }),
    ).rejects.toThrow(/control/);
  });

  test("refuses a key folder or key file reached through a link, and writes nothing there", async () => {
    symlinkSync(elsewhere, hostKeyDirectory(home));
    chmodSync(elsewhere, 0o700);
    await expect(store().save(ACCOUNT, { address: ADDRESS, key: KEY })).rejects.toThrow(
      /not a link/,
    );
    expect(existsSync(path.join(elsewhere, `${ACCOUNT}.json`))).toBe(false);
    rmSync(hostKeyDirectory(home));

    const keys = store();
    await keys.save("gateway-other", { address: ADDRESS, key: KEY });
    const outside = path.join(elsewhere, "planted.json");
    writeFileSync(outside, JSON.stringify({ address: ADDRESS, key: "planted" }), { mode: 0o600 });
    symlinkSync(outside, path.join(hostKeyDirectory(home), `${ACCOUNT}.json`));
    await expect(keys.keyFor(ACCOUNT, ADDRESS)).rejects.toThrow(/not a link/);
    await expect(keys.save(ACCOUNT, { address: ADDRESS, key: KEY })).rejects.toThrow(/not a link/);
    expect(readFileSync(outside, "utf8")).toContain("planted");
  });

  test("refuses a key folder or key file that others can open", async () => {
    const keys = store();
    await keys.save(ACCOUNT, { address: ADDRESS, key: KEY });
    const file = path.join(hostKeyDirectory(home), `${ACCOUNT}.json`);

    chmodSync(file, 0o644);
    await expect(keys.keyFor(ACCOUNT, ADDRESS)).rejects.toThrow(/nobody else/);
    chmodSync(file, 0o600);
    chmodSync(hostKeyDirectory(home), 0o755);
    await expect(keys.keyFor(ACCOUNT, ADDRESS)).rejects.toThrow(/nobody else/);
  });

  test("keeps the key folder out of Time Machine on a Mac, checked on every save", async () => {
    const excluded = vi.fn(async () => true);
    const keys = createHostKeyStore(home, { platform: "darwin", excludeFromBackups: excluded });
    await keys.save(ACCOUNT, { address: ADDRESS, key: KEY });
    await keys.save(ACCOUNT, { address: ADDRESS, key: KEY });
    expect(excluded).toHaveBeenCalledTimes(2);
    expect(excluded).toHaveBeenCalledWith(hostKeyDirectory(home));

    const notExcluded = vi.fn(async () => true);
    await createHostKeyStore(elsewhere, {
      platform: "linux",
      excludeFromBackups: notExcluded,
    }).save(ACCOUNT, { address: ADDRESS, key: KEY });
    expect(notExcluded).not.toHaveBeenCalled();
  });

  test("removes a key at start and after any settings change once its account is gone", async () => {
    const keys = store();
    // `constructor` names an Object.prototype member, so a plain lookup would find it.
    for (const account of [ACCOUNT, "gateway-orphan", "gateway-tombstoned", "constructor"]) {
      await keys.save(account, { address: ADDRESS, key: KEY });
    }
    const config = settings({ [ACCOUNT]: {}, "gateway-tombstoned": { removed: true } });
    const detach = attachHostKeyCleanup({ store: config.port, keys });
    await vi.waitFor(async () => expect(await keys.accounts()).toEqual([ACCOUNT]));

    config.set({});
    config.fire({ providers: {} });
    await vi.waitFor(async () => expect(await keys.accounts()).toEqual([]));
    detach();
  });

  test("a settings change is judged by the settings when its sweep runs, not when it fired", async () => {
    const keys = store();
    const config = settings({});
    attachHostKeyCleanup({ store: config.port, keys });
    // The account is configured, then its key saved, as callers must.
    config.set({ [ACCOUNT]: {} });
    await keys.save(ACCOUNT, { address: ADDRESS, key: KEY });
    const before = config.reads();
    // A change notified with settings from before the account existed.
    config.fire({ providers: {} });
    await vi.waitFor(() => expect(config.reads()).toBeGreaterThan(before));
    // That cleanup now holds the store's lock; a removal queues behind it and ends after it.
    await keys.remove("gateway-unrelated");
    expect(await keys.accounts()).toEqual([ACCOUNT]);
  });

  test("refuses to save a key for an account that is not configured", async () => {
    const keys = createHostKeyStore(home, {
      platform: "linux",
      excludeFromBackups: async () => true,
      isConfigured: (accountId) => accountId === "gateway-other",
    });
    await expect(keys.save(ACCOUNT, { address: ADDRESS, key: KEY })).rejects.toThrow(
      /not configured/,
    );
    await keys.save("gateway-other", { address: ADDRESS, key: KEY });
    expect(await keys.accounts()).toEqual(["gateway-other"]);
  });

  test("removes a key copy left in a temporary file by a failed or interrupted write", async () => {
    const keys = store();
    await keys.save(ACCOUNT, { address: ADDRESS, key: KEY });
    const leftover = path.join(hostKeyDirectory(home), `.${ACCOUNT}.4242.${randomUUID()}`);
    writeFileSync(leftover, JSON.stringify({ address: ADDRESS, key: KEY }), { mode: 0o600 });
    attachHostKeyCleanup({ store: settings({ [ACCOUNT]: {} }).port, keys });
    await vi.waitFor(() => expect(existsSync(leftover)).toBe(false));
    expect(await keys.accounts()).toEqual([ACCOUNT]);
  });
});
