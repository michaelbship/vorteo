import express from "express";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { createRequireBearerMiddleware, hashDaemonPassword } from "../../auth.js";
import { DaemonConfigStore } from "../../daemon-config-store.js";
import { createHostKeyStore, hostKeyDirectory } from "../../host-keys/host-key-store.js";
import type { GatewayClient } from "../../gateway/gateway-client.js";
import { createGatewaySource } from "../../gateway/gateway-source.js";
import { loadPersistedConfig } from "../../persisted-config.js";
import type { InstallationSettingsAdmission } from "../settings/admission.js";
import { readInstallationSettings } from "../settings/projection.js";
import {
  mountProviderSecretsConsumer,
  PROVIDER_SECRETS_ROUTE,
} from "./provider-secrets-consumer.js";

const ADDRESS = "http://127.0.0.1:19870/gateway";
const OTHER_ADDRESS = "http://127.0.0.1:19871";
const KEY = "synthetic-gateway-key-for-tests";
const SECRET = { address: ADDRESS, key: KEY };
const PASSWORD = "synthetic-daemon-password";
const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const dispose of cleanup.splice(0).toReversed()) await dispose();
});

async function fixture(
  extra: {
    onGatewayKeyDelivered?: (providerId: string) => void;
    environment?: "host" | "container";
  } = {},
) {
  const home = await mkdtemp(join(tmpdir(), "gateway-key-delivery-"));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const environment = extra.environment ?? "host";
  const binding = {
    installationId: randomUUID(),
    serverId: environment === "host" ? "host" : "dev",
    environment,
    revision: 1,
  };
  const creationId = randomUUID();
  const id = `gateway-account-${creationId}`;
  const definitionId = "shared-gateway";
  const definition = {
    id: definitionId,
    providerType: "claude",
    bindings: { [binding.serverId]: id },
    policy: { enabled: true },
  };
  const accountSetup = { provider: "gateway", creationId, address: ADDRESS, plainHttp: false };
  // The fixture represents the negotiated coordinator reply before its shared schema is merged.
  Object.assign(definition, { accountSetup });
  const initial = MutableDaemonConfigSchema.parse({
    mcp: { injectIntoAgents: false },
    providers: {
      [id]: {
        extends: "claude",
        gateway: {},
        enabled: true,
        env: {
          CLAUDE_CONFIG_DIR: join(home, "gateway-accounts", id),
          ANTHROPIC_BASE_URL: ADDRESS,
          ANTHROPIC_API_KEY: "",
          ANTHROPIC_AUTH_TOKEN: "",
        },
      },
    },
    sharedProviderPreferences: {
      version: 1,
      revision: 1,
      providers: {},
      legacyProfiles: {},
      installation: binding,
    },
  });
  const authority: InstallationSettingsAdmission = {
    ...binding,
    installationInstructions: "",
    settings: { ...readInstallationSettings(initial), providerDefinitions: [definition] },
  };
  const authorityReads: number[] = [];
  let pauseRead: (() => Promise<void>) | undefined;
  const store = new DaemonConfigStore(home, initial, undefined, {
    installationSettingsReader: {
      read: async () => {
        authorityReads.push(authority.revision);
        await pauseRead?.();
        return structuredClone(authority);
      },
    },
  });
  let pauseSave: (() => Promise<void>) | undefined;
  const hostKeys = createHostKeyStore(home, {
    platform: "darwin",
    excludeFromBackups: async () => {
      await pauseSave?.();
      return true;
    },
  });
  const applied: string[] = [];
  const app = express();
  app.use(createRequireBearerMiddleware({ password: await hashDaemonPassword(PASSWORD) }));
  app.use(express.json());
  let observeRequest: (() => void) | undefined;
  app.use(PROVIDER_SECRETS_ROUTE, (_req, _res, next) => {
    next();
    observeRequest?.();
  });
  const options = {
    paseoHome: home,
    store,
    hostKeys,
    onApplied: (providerId: string) => applied.push(providerId),
    ...extra,
  };
  mountProviderSecretsConsumer(app, options);
  const server = app.listen(0, "127.0.0.1");
  cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const listen = server.address();
  if (!listen || typeof listen === "string") throw Error("listener unavailable");
  const url = `http://127.0.0.1:${listen.port}${PROVIDER_SECRETS_ROUTE}`;
  const delivery = {
    kind: "gateway",
    installationId: binding.installationId,
    serverId: binding.serverId,
    definitionId,
    providerId: id,
    revision: 1,
    policyRevision: 1,
    values: SECRET,
    overwrite: [],
  };
  const request = (body: unknown = delivery, authenticated = true) =>
    fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(authenticated ? { Authorization: `Bearer ${PASSWORD}` } : {}),
      },
      body: JSON.stringify(body),
    });
  const exclude = () => {
    authority.settings.resourceExclusions.host = {
      terminalProfileIds: [],
      metadataProviderIds: [],
      providerIds: [definitionId],
    };
  };
  return {
    accountSetup,
    applied,
    authority,
    authorityReads,
    delivery,
    exclude,
    home,
    hostKeys,
    id,
    before: store.get(),
    request,
    store,
    observeRequests: (observe: () => void) => {
      observeRequest = observe;
    },
    pauseAuthorityRead: (pause: () => Promise<void>) => {
      pauseRead = pause;
    },
    pauseHostKeySave: (pause: () => Promise<void>) => {
      pauseSave = pause;
    },
  };
}

test("accepts only a current authorized gateway binding at its canonical address", async () => {
  const f = await fixture();
  expect((await f.request(f.delivery, false)).status).toBe(401);
  for (const mismatch of [
    { installationId: randomUUID() },
    { definitionId: "different-definition" },
    { serverId: "dev" },
    { providerId: `gateway-account-${randomUUID()}` },
    { policyRevision: 2 },
    { values: { address: OTHER_ADDRESS, key: KEY } },
  ]) {
    expect((await f.request({ ...f.delivery, ...mismatch })).status).toBe(409);
  }
  expect((await f.request({ ...f.delivery, values: { ...SECRET, extra: KEY } })).status).toBe(400);
  f.accountSetup.address = OTHER_ADDRESS;
  expect((await f.request()).status).toBe(409);
  expect(
    (await f.request({ ...f.delivery, values: { address: OTHER_ADDRESS, key: KEY } })).status,
  ).toBe(409);
  f.accountSetup.address = ADDRESS;
  f.accountSetup.plainHttp = true;
  expect((await f.request()).status).toBe(409);
  f.accountSetup.plainHttp = false;
  expect(await f.hostKeys.accounts()).toEqual([]);

  const response = await f.request();
  expect(response.status).toBe(200);
  const body = await response.text();
  expect(body).not.toContain(KEY);
  expect(body).not.toContain(ADDRESS);
  expect(JSON.parse(body)).toMatchObject({ kind: "gateway", phase: "applied", conflicts: [] });
  expect(await f.hostKeys.keyFor(f.id, ADDRESS)).toEqual({ outcome: "ok", ...SECRET });
  expect(await f.hostKeys.keyFor(f.id, OTHER_ADDRESS)).toEqual({ outcome: "address_changed" });
  expect(f.store.get()).toEqual(f.before);
  expect(JSON.stringify(loadPersistedConfig(f.home))).not.toContain(KEY);
  const directory = join(f.home, "gateway-key-deliveries");
  const [journal] = await readdir(directory);
  expect(await readFile(join(directory, journal!), "utf8")).not.toContain(KEY);
  expect(await readFile(join(directory, journal!), "utf8")).not.toContain(ADDRESS);
});

test("replays the same receipt, repairs a missing private key, and rejects conflicting revisions", async () => {
  const f = await fixture();
  const initial = await f.request();
  expect(initial.status).toBe(200);
  const receipt = await initial.json();
  const replay = await f.request();
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual(receipt);
  expect(f.applied).toEqual([f.id]);

  expect(
    (await f.request({ ...f.delivery, values: { ...SECRET, key: "different-key" } })).status,
  ).toBe(409);
  expect((await f.request({ ...f.delivery, values: {} })).status).toBe(409);
  await rm(hostKeyDirectory(f.home), { recursive: true });
  expect(await f.hostKeys.keyFor(f.id, ADDRESS)).toEqual({ outcome: "missing" });
  const restored = await f.request();
  expect(restored.status).toBe(200);
  expect(await restored.json()).toEqual(receipt);
  expect(await f.hostKeys.keyFor(f.id, ADDRESS)).toEqual({ outcome: "ok", ...SECRET });
  expect(f.applied).toEqual([f.id, f.id]);

  f.exclude();
  f.authority.revision = 2;
  expect((await f.request({ ...f.delivery, revision: 2, policyRevision: 2 })).status).toBe(409);
  f.authority.settings.providerDefinitions = [];
  const withdrawal = { ...f.delivery, revision: 2, policyRevision: 2, values: {} };
  expect((await f.request({ ...withdrawal, definitionId: "different-definition" })).status).toBe(
    409,
  );
  expect((await f.request(withdrawal)).status).toBe(200);
  expect((await f.request(withdrawal)).status).toBe(200);
  expect(await f.hostKeys.keyFor(f.id, ADDRESS)).toEqual({ outcome: "missing" });
  expect((await f.request({ ...withdrawal, revision: 1 })).status).toBe(409);
});

test("withdrawal wins when exclusion changes during a private key write", async () => {
  const f = await fixture();
  const writing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const releaseWithdrawal = Promise.withResolvers<void>();
  f.pauseHostKeySave(async () => {
    writing.resolve();
    await release.promise;
  });
  const first = f.request();
  try {
    // A rejected request also resolves this race so the red test fails without a timeout.
    expect(
      await Promise.race([writing.promise, first.then((response) => response.status)]),
    ).toBeUndefined();
    f.exclude();
    f.authority.revision = 2;
    f.pauseAuthorityRead(() =>
      f.authorityReads.length === 3 ? releaseWithdrawal.promise : Promise.resolve(),
    );
    const withdrawalEntered = Promise.withResolvers<void>();
    f.observeRequests(withdrawalEntered.resolve);
    const withdrawn = f.request({ ...f.delivery, revision: 2, policyRevision: 2, values: {} });
    await withdrawalEntered.promise;
    expect(f.authorityReads).toEqual([1]);
    release.resolve();
    expect((await first).status).toBe(409);
    // The queued withdrawal cannot remove the key until it reads authority.
    expect(await f.hostKeys.keyFor(f.id, ADDRESS)).toEqual({ outcome: "missing" });
    releaseWithdrawal.resolve();
    expect((await withdrawn).status).toBe(200);
    expect(await f.hostKeys.keyFor(f.id, ADDRESS)).toEqual({ outcome: "missing" });
    expect(f.applied).toEqual([f.id]);
  } finally {
    release.resolve();
    releaseWithdrawal.resolve();
  }
});

test("a failed withdrawal receipt cannot let an older delivery restore the key", async () => {
  const f = await fixture();
  expect((await f.request()).status).toBe(200);
  const withdrawal = { ...f.delivery, revision: 2, values: {} };
  f.pauseAuthorityRead(async () => {
    // Change policy during the final authorization, after the private key was removed.
    if (f.authorityReads.length === 4) f.authority.revision = 2;
  });
  expect((await f.request(withdrawal)).status).toBe(409);
  expect(await f.hostKeys.keyFor(f.id, ADDRESS)).toEqual({ outcome: "missing" });

  expect((await f.request({ ...f.delivery, policyRevision: 2 })).status).toBe(409);
  expect((await f.request({ ...withdrawal, policyRevision: 2 })).status).toBe(200);
  expect((await f.request({ ...f.delivery, policyRevision: 2 })).status).toBe(409);
  expect(await f.hostKeys.keyFor(f.id, ADDRESS)).toEqual({ outcome: "missing" });
});

test("ordinary secret delivery cannot write gateway credentials into daemon configuration", async () => {
  const f = await fixture();
  const { kind: _kind, ...scope } = f.delivery;
  const ordinary = {
    ...scope,
    values: { ANTHROPIC_AUTH_TOKEN: KEY },
    overwrite: ["ANTHROPIC_AUTH_TOKEN"],
  };
  expect((await f.request(ordinary)).status).toBe(409);
  expect(f.store.get()).toEqual(f.before);
  expect(JSON.stringify(loadPersistedConfig(f.home))).not.toContain(KEY);
});

test("the owner saving the same key again reopens a rejected key on the Host", async () => {
  let accepted = false;
  const listModels = vi.fn<GatewayClient["listModels"]>(async () =>
    accepted ? { outcome: "ok", models: ["m"] } : { outcome: "key_rejected" },
  );
  let source: ReturnType<typeof createGatewaySource> | undefined;
  const f = await fixture({
    onGatewayKeyDelivered: (providerId) => source?.keyDelivered(providerId),
  });
  source = createGatewaySource({ client: { listModels }, keys: f.hostKeys });
  const account = { id: f.id, address: ADDRESS, plainHttp: false };

  expect((await f.request()).status).toBe(200);
  expect(await source.list(account, { force: true })).toMatchObject({
    outcome: "key_rejected",
  });
  // The gateway fixes the key's permission. The automatic guard still never resends it.
  accepted = true;
  expect(await source.list(account, { force: true })).toMatchObject({
    outcome: "key_rejected",
  });
  expect(listModels).toHaveBeenCalledTimes(1);

  // The owner saves the same key again: the coordinator delivers it to the Host.
  expect((await f.request()).status).toBe(200);
  expect(await source.list(account, { force: false })).toEqual({
    outcome: "ok",
    models: ["m"],
  });
  expect(listModels).toHaveBeenCalledTimes(2);
});

test("a container daemon refuses gateway key writes while accepting keyless withdrawal of stale copies", async () => {
  const f = await fixture({ environment: "container" });
  expect((await f.request()).status).toBe(409);
  expect(await f.hostKeys.keyFor(f.id, ADDRESS)).toEqual({ outcome: "missing" });

  // A stale key written before this cut can still be withdrawn by a keyless delivery.
  await f.hostKeys.save(f.id, SECRET);
  expect(await f.hostKeys.keyFor(f.id, ADDRESS)).toEqual({ outcome: "ok", ...SECRET });
  expect((await f.request({ ...f.delivery, revision: 2, values: {} })).status).toBe(200);
  expect(await f.hostKeys.keyFor(f.id, ADDRESS)).toEqual({ outcome: "missing" });
});

test("a container daemon accepts keyless withdrawal as a no-op even without a projected definition or prior journal", async () => {
  const f = await fixture({ environment: "container" });
  f.authority.settings.providerDefinitions = [];
  const response = await f.request({ ...f.delivery, values: {} });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ kind: "gateway", phase: "applied", conflicts: [] });
  expect(await f.hostKeys.keyFor(f.id, ADDRESS)).toEqual({ outcome: "missing" });
});
