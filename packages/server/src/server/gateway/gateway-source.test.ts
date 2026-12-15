import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createHostKeyStore, type HostKeyStore } from "../host-keys/host-key-store.js";
import type { GatewayClient } from "./gateway-client.js";
import { createGatewaySource, GATEWAY_MIN_INTERVAL_MS } from "./gateway-source.js";

const ACCOUNT = { id: "gateway-acme", address: "https://gw.example.test", plainHttp: false };

let home: string;
let keys: HostKeyStore;

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "gateway-source-"));
  keys = createHostKeyStore(home, { platform: "linux" });
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

test("a rejected key is sent once, however often the list is refreshed, until another key is saved", async () => {
  let time = 0;
  const listModels = vi.fn<GatewayClient["listModels"]>(async (_address, key) =>
    key === "sk-new-key" ? { outcome: "ok", models: ["m"] } : { outcome: "key_rejected" },
  );
  const source = createGatewaySource({ client: { listModels }, keys, now: () => time });
  await keys.save(ACCOUNT.id, { address: ACCOUNT.address, key: "sk-old-key" });

  for (let refresh = 0; refresh < 3; refresh += 1) {
    time += GATEWAY_MIN_INTERVAL_MS * 2;
    expect(await source.list(ACCOUNT, { force: true })).toMatchObject({ outcome: "key_rejected" });
  }
  expect(listModels).toHaveBeenCalledTimes(1);

  await keys.save(ACCOUNT.id, { address: ACCOUNT.address, key: "sk-new-key" });
  expect(await source.list(ACCOUNT, { force: true })).toEqual({ outcome: "ok", models: ["m"] });
  expect(listModels).toHaveBeenCalledTimes(2);
});

test("the owner's successful Test of the same key reopens the latch once; nothing else does", async () => {
  let time = 0;
  let accepted = false;
  const listModels = vi.fn<GatewayClient["listModels"]>(async () =>
    accepted ? { outcome: "ok", models: ["m"] } : { outcome: "key_rejected" },
  );
  const source = createGatewaySource({ client: { listModels }, keys, now: () => time });
  await keys.save(ACCOUNT.id, { address: ACCOUNT.address, key: "sk-same-key" });
  expect(await source.list(ACCOUNT, { force: true })).toMatchObject({ outcome: "key_rejected" });

  // The gateway now accepts the key, but the automatic guard still never resends it.
  accepted = true;
  time += GATEWAY_MIN_INTERVAL_MS * 2;
  expect(await source.list(ACCOUNT, { force: true })).toMatchObject({ outcome: "key_rejected" });
  // A Test of another key reopens nothing.
  expect(source.keyAccepted({ key: "sk-other-key", ...ACCOUNT })).toEqual([]);
  expect(listModels).toHaveBeenCalledTimes(1);

  // The owner's Test of this very key at this gateway reopens it.
  expect(source.keyAccepted({ key: "sk-same-key", ...ACCOUNT })).toEqual([ACCOUNT.id]);
  expect(await source.list(ACCOUNT, { force: false })).toEqual({ outcome: "ok", models: ["m"] });
  expect(listModels).toHaveBeenCalledTimes(2);
});

test("asks one account's gateway at most once a minute, even when a refresh is forced", async () => {
  let time = 0;
  const listModels = vi.fn<GatewayClient["listModels"]>(async () => ({ outcome: "unreachable" }));
  const source = createGatewaySource({ client: { listModels }, keys, now: () => time });
  await keys.save(ACCOUNT.id, { address: ACCOUNT.address, key: "sk-key" });

  await source.list(ACCOUNT, { force: true });
  time += GATEWAY_MIN_INTERVAL_MS - 1;
  await source.list(ACCOUNT, { force: true });
  expect(listModels).toHaveBeenCalledTimes(1);
  time += 1;
  await source.list(ACCOUNT, { force: true });
  expect(listModels).toHaveBeenCalledTimes(2);
});

test("throttles thrown model discovery failures and retains the last successful list", async () => {
  let time = 0;
  const listModels = vi
    .fn<GatewayClient["listModels"]>()
    .mockRejectedValueOnce(new Error("synthetic discovery failure"))
    .mockResolvedValueOnce({ outcome: "ok", models: ["m"] })
    .mockRejectedValueOnce(new Error("synthetic discovery failure"));
  const source = createGatewaySource({ client: { listModels }, keys, now: () => time });
  await keys.save(ACCOUNT.id, { address: ACCOUNT.address, key: "sk-key" });

  const firstFailure = { outcome: "unreachable", lastModels: null };
  await expect(source.list(ACCOUNT, { force: true })).resolves.toEqual(firstFailure);
  time += GATEWAY_MIN_INTERVAL_MS - 1;
  await expect(source.list(ACCOUNT, { force: true })).resolves.toEqual(firstFailure);
  expect(listModels).toHaveBeenCalledTimes(1);

  time += 1;
  await expect(source.list(ACCOUNT, { force: true })).resolves.toEqual({
    outcome: "ok",
    models: ["m"],
  });
  time += GATEWAY_MIN_INTERVAL_MS;
  const laterFailure = { outcome: "unreachable", lastModels: ["m"] };
  await expect(source.list(ACCOUNT, { force: true })).resolves.toEqual(laterFailure);
  await expect(source.list(ACCOUNT, { force: true })).resolves.toEqual(laterFailure);
  expect(listModels).toHaveBeenCalledTimes(3);
});

test("a Test reopens only the gateway it tested, by destination and plain-http consent", async () => {
  const OTHER = { id: "gateway-other", address: "https://gw-two.example.test", plainHttp: false };
  const listModels = vi.fn<GatewayClient["listModels"]>(async () => ({ outcome: "key_rejected" }));
  const source = createGatewaySource({ client: { listModels }, keys });
  for (const account of [ACCOUNT, OTHER]) {
    await keys.save(account.id, { address: account.address, key: "sk-shared-key" });
    expect(await source.list(account, { force: true })).toMatchObject({ outcome: "key_rejected" });
  }
  // The same key tested at the first gateway, with a trailing /v1 as pasted, reopens only it.
  expect(
    source.keyAccepted({
      key: "sk-shared-key",
      address: `${ACCOUNT.address}/v1/`,
      plainHttp: false,
    }),
  ).toEqual([ACCOUNT.id]);
  // Another consent for the same address matches nothing.
  expect(source.keyAccepted({ key: "sk-shared-key", ...OTHER, plainHttp: true })).toEqual([]);
  listModels.mockResolvedValue({ outcome: "ok", models: ["m"] });
  expect(await source.list(ACCOUNT, { force: true })).toEqual({ outcome: "ok", models: ["m"] });
  expect(await source.list(OTHER, { force: true })).toMatchObject({ outcome: "key_rejected" });
});

test("a key delivered again reopens that account's rejection once, whatever its digest", async () => {
  let time = 0;
  const listModels = vi.fn<GatewayClient["listModels"]>(async () => ({ outcome: "key_rejected" }));
  const source = createGatewaySource({ client: { listModels }, keys, now: () => time });
  await keys.save(ACCOUNT.id, { address: ACCOUNT.address, key: "sk-same-key" });
  expect(await source.list(ACCOUNT, { force: true })).toMatchObject({ outcome: "key_rejected" });
  expect(source.keyDelivered("gateway-unrelated")).toBe(false);
  // The owner saved the same key again and it reached this daemon: one more try.
  expect(source.keyDelivered(ACCOUNT.id)).toBe(true);
  listModels.mockResolvedValue({ outcome: "ok", models: ["m"] });
  expect(await source.list(ACCOUNT, { force: false })).toEqual({ outcome: "ok", models: ["m"] });
  expect(listModels).toHaveBeenCalledTimes(2);
  // Nothing latched: a delivery reopens nothing.
  expect(source.keyDelivered(ACCOUNT.id)).toBe(false);
});
