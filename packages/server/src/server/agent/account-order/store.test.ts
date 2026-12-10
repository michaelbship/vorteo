import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AccountOrder } from "@getpaseo/protocol/account-order";
import { ACCOUNT_ORDER_FILE, AccountOrderStore } from "./store.js";

const HOME_ACCOUNT = "installation-account/11111111-1111-4111-8111-111111111111";
const STUDIO_ACCOUNT = "installation-account/22222222-2222-4222-8222-222222222222";

const order: AccountOrder = {
  version: 1,
  enabled: true,
  rows: [
    { account: HOME_ACCOUNT, resets: { weekly: "keep", fable: "ask" } },
    { account: STUDIO_ACCOUNT },
    { account: "codex-studio" },
  ],
  afterLast: "ask",
};

let home: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "account-order-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

test("stores the order in its own file and preserves the revision on clear", async () => {
  const store = new AccountOrderStore({ paseoHome: home });
  expect(await store.read()).toEqual({ kind: "none" });

  const saved = await store.write({ order, expectedRevision: null });
  expect(saved).toEqual({ kind: "stored", revision: 1, order });
  expect(await new AccountOrderStore({ paseoHome: home }).read()).toEqual(saved);
  // Nothing goes into config.json, which an older daemon validates strictly.
  expect(await readdir(home)).toEqual([ACCOUNT_ORDER_FILE]);

  const moved = { ...order, rows: [order.rows[1], order.rows[0], order.rows[2]] };
  expect(await store.write({ order: moved, expectedRevision: 1 })).toMatchObject({ revision: 2 });

  const cleared = { kind: "cleared", revision: 3 };
  expect(await store.write({ order: null, expectedRevision: 2 })).toEqual(cleared);
  expect(await readdir(home)).toEqual([ACCOUNT_ORDER_FILE]);
  expect(await store.read()).toEqual(cleared);
});

test("refuses a stale revision, an invalid order and automatic reset spending, writing nothing", async () => {
  const store = new AccountOrderStore({ paseoHome: home });
  await store.write({ order, expectedRevision: null });
  const before = await readFile(path.join(home, ACCOUNT_ORDER_FILE), "utf8");

  await expect(store.write({ order: null, expectedRevision: null })).rejects.toMatchObject({
    code: "conflict",
  });
  const twice = { ...order, rows: [order.rows[0], order.rows[0]] };
  const arrivalProfile = {
    ...order,
    rows: [{ account: "codex-studio", arrivalProfileId: "shared-profile/codex/build" }],
  };
  await expect(store.write({ order: arrivalProfile, expectedRevision: 1 })).rejects.toMatchObject({
    code: "invalid",
  });
  await expect(store.write({ order: twice, expectedRevision: 1 })).rejects.toMatchObject({
    code: "invalid",
  });
  const spends = { ...order, rows: [{ account: HOME_ACCOUNT, resets: { weekly: "use" } }] };
  await expect(store.write({ order: spends, expectedRevision: 1 })).rejects.toMatchObject({
    code: "unsupported",
  });

  expect(await readFile(path.join(home, ACCOUNT_ORDER_FILE), "utf8")).toBe(before);
});

test("rejects a stale write after the order is cleared and recreated", async () => {
  const store = new AccountOrderStore({ paseoHome: home });
  await store.write({ order, expectedRevision: null });
  await store.write({ order: null, expectedRevision: 1 });

  const reopened = new AccountOrderStore({ paseoHome: home });
  const cleared = await reopened.read();
  const revision = cleared.kind === "none" ? null : cleared.revision;
  const replacement = { ...order, afterLast: "wait" };
  const recreated = await reopened.write({ order: replacement, expectedRevision: revision });

  await expect(reopened.write({ order, expectedRevision: 1 })).rejects.toMatchObject({
    code: "conflict",
  });
  expect(await reopened.read()).toEqual(recreated);
});

test("a later version moves nothing here, stays readable and can be replaced by the owner", async () => {
  const later = { version: 2, enabled: true, steps: [{ account: HOME_ACCOUNT }] };
  await writeFile(
    path.join(home, ACCOUNT_ORDER_FILE),
    JSON.stringify({ revision: 7, order: later }),
  );
  const store = new AccountOrderStore({ paseoHome: home });

  expect(await store.read()).toEqual({
    kind: "unusable",
    problem: "unsupported-version",
    revision: 7,
    order: later,
  });
  expect(await store.write({ order, expectedRevision: 7 })).toEqual({
    kind: "stored",
    revision: 8,
    order,
  });
});
