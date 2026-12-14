import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express, { type Express } from "express";
import { afterEach, expect, test, vi } from "vitest";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { BUILTIN_PROVIDER_IDS } from "@getpaseo/protocol/provider-manifest";
import { createGatewayAccount } from "../../../services/provider-login/create-account.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { ProviderSnapshotManager } from "../../agent/provider-snapshot-manager.js";
import { createRequireBearerMiddleware, hashDaemonPassword } from "../../auth.js";
import { DaemonConfigStore } from "../../daemon-config-store.js";
import { createGatewayClient, gatewaySender } from "../../gateway/gateway-client.js";
import { gatewayAccountsDirectory } from "../../gateway/gateway-entry.js";
import { createGatewaySource } from "../../gateway/gateway-source.js";
import { attachHostKeyCleanup } from "../../host-keys/host-key-cleanup.js";
import { createHostKeyStore, hostKeyDirectory } from "../../host-keys/host-key-store.js";
import { InstallationConfigSchema } from "../config.js";
import { GATEWAY_DEFINITIONS_FILE } from "../settings/gateway-definitions-file.js";
import { SettingsEnvironmentFake } from "../settings/fakes.js";
import { projectInstallationSettings, readInstallationSettings } from "../settings/projection.js";
import { createSettingsJournal } from "../settings/runtime.js";
import { InstallationSettingsService } from "../settings/service.js";
import { mountProviderSecretsConsumer } from "./provider-secrets-consumer.js";
import {
  mountProviderSecretsRoutes,
  PROVIDER_SECRETS_OWNER_ROOT,
} from "./provider-secrets-routes.js";
import { createProviderSecretsRuntime } from "./provider-secrets-runtime.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).toReversed()) await dispose();
});

async function loopback(app: Express) {
  const server = app.listen(0, "127.0.0.1");
  cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const listening = server.address();
  if (!listening || typeof listening === "string") throw new Error("Expected a loopback listener");
  return { address: `http://127.0.0.1:${listening.port}`, endpoint: `127.0.0.1:${listening.port}` };
}

const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

test("an unreadable gateway file leaves every Host key in place; a real removal still withdraws it", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "gateway-unreadable-"));
  cleanup.push(() => rm(fixture, { recursive: true, force: true }));
  const paseoHome = join(fixture, "host");
  const stateDir = join(fixture, "coordinator");
  const sharedSettings = join(stateDir, "shared-settings");
  await Promise.all([mkdir(paseoHome), mkdir(sharedSettings, { recursive: true })]);

  const key = randomUUID();
  const stub = express();
  stub.get("/v1/models", (req, res) => {
    if (req.get("Authorization") !== `Bearer ${key}`) return void res.sendStatus(401);
    res.json({ data: [{ id: "demo-model" }] });
  });
  const { address } = await loopback(stub);

  const serverId = "demo-host";
  const installationId = randomUUID();
  const creationId = randomUUID();
  const providerId = `gateway-account-${creationId}`;
  const gateway: InstallationProvider = {
    id: `managed/${creationId}`,
    providerType: "claude",
    bindings: { [serverId]: providerId },
    policy: { label: "Demo gateway" },
    accountSetup: { provider: "gateway", creationId, address },
  };

  // The coordinator's settings, from its journal on disk; a restart reads them again.
  const startSettings = () =>
    new InstallationSettingsService(createSettingsJournal(sharedSettings), [
      new SettingsEnvironmentFake(serverId),
    ]);
  let settings = startSettings();
  await settings.reconcile();
  const base = settings.snapshot();
  await settings.update({
    expectedRevision: base.revision,
    settings: { providerDefinitions: [...(base.settings!.providerDefinitions ?? []), gateway] },
  });
  await settings.reconcile();

  // The Host daemon: config store, key store, gateway catalog and key consumer.
  const admitted = {
    installationId,
    serverId,
    environment: "host" as const,
    revision: settings.snapshot().revision,
  };
  const initial = MutableDaemonConfigSchema.parse({
    mcp: { injectIntoAgents: false },
    sharedProviderPreferences: {
      version: 1,
      revision: 1,
      providers: {},
      legacyProfiles: {},
      installation: admitted,
    },
  });
  const store = new DaemonConfigStore(paseoHome, initial, undefined, {
    installationSettingsReader: {
      read: async () => ({
        ...admitted,
        installationInstructions: "",
        settings: {
          ...readInstallationSettings(initial),
          paidUsage: { mode: "per-account", accounts: {} },
          ...structuredClone(settings.snapshot().settings!),
        },
      }),
    },
  });
  await createGatewayAccount({ paseoHome, store, creationId, name: "Demo gateway", address });
  const hostKeys = createHostKeyStore(paseoHome, { excludeFromBackups: async () => true });
  const manager = new ProviderSnapshotManager({
    logger: createTestLogger(),
    providerOverrides: {
      ...Object.fromEntries(BUILTIN_PROVIDER_IDS.map((id) => [id, { enabled: false }])),
      ...store.get().providers,
    },
    hostKeys,
    gatewayAccountsRoot: gatewayAccountsDirectory(paseoHome),
    gatewaySource: createGatewaySource({
      client: createGatewayClient({ fetch: gatewaySender(fetch) }),
      keys: hostKeys,
    }),
  });
  cleanup.push(async () => manager.destroy());
  const hostEntry = async () => {
    await manager.refreshSettingsSnapshot({ providers: [providerId] });
    return manager.getSnapshot().records.find(({ entry }) => entry.provider === providerId)?.entry;
  };
  const hostPassword = randomUUID();
  const host = express();
  host.use(createRequireBearerMiddleware({ password: await hashDaemonPassword(hostPassword) }));
  host.use(express.json());
  const deliveries: Array<{ carriesKey: boolean }> = [];
  host.use((req, _res, next) => {
    if (req.method === "POST")
      deliveries.push({ carriesKey: JSON.stringify(req.body ?? {}).includes(key) });
    next();
  });
  mountProviderSecretsConsumer(host, { hostKeys, paseoHome, store });
  const { endpoint } = await loopback(host);

  const config = InstallationConfigSchema.parse({
    public: {
      version: 1,
      installationId,
      origin: "https://example.test",
      environments: [{ kind: "host", serverId, endpoint, useTls: false }],
    },
    listenPort: 4000,
    webDistDir: fixture,
    stateDir,
    ownerPasswordHash: "$2-fixture",
    hostAgentTokenHash: "a".repeat(64),
    containerAgentTokenHash: "b".repeat(64),
    host: { endpoint, password: hostPassword, launchdService: "gui/501/local.vorteo.demo" },
  });
  let hello = {};
  const connect = async () => ({
    getLastServerInfoMessage: () => hello,
    getProvidersSnapshot: async () => ({
      entries: manager.getSnapshot().records.map(({ entry }) => entry),
    }),
    close: async () => {},
  });
  const startRuntime = () =>
    createProviderSecretsRuntime(config, settings, undefined, {
      inspect: async () => ({
        features: { installationSettingsAuthority: true, gatewayKeyDelivery: true },
        providers: {},
      }),
      connect,
    });
  let runtime = startRuntime();
  const ownerPassword = randomUUID();
  // The routes take the runtime once; the owner only saves the key before any restart.
  const ownerApp = express();
  ownerApp.use(
    createRequireBearerMiddleware({ password: await hashDaemonPassword(ownerPassword) }),
  );
  ownerApp.use(express.json());
  mountProviderSecretsRoutes(ownerApp, runtime);
  const ownerOrigin = (await loopback(ownerApp)).address;
  const saved = await fetch(`${ownerOrigin}${PROVIDER_SECRETS_OWNER_ROOT}/set`, {
    method: "POST",
    headers: { Authorization: `Bearer ${ownerPassword}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: "gateway",
      definitionId: gateway.id,
      expectedRevision: settings.snapshot().revision,
      value: key,
    }),
  });
  expect(saved.status).toBe(200);
  await runtime.reconcile();
  const keyFile = join(hostKeyDirectory(paseoHome), `${providerId}.json`);
  expect(await hostEntry()).toMatchObject({ status: "ready" });
  const keyBefore = sha(keyFile);

  // The definitions file becomes unreadable (a wrong permission), and the coordinator restarts.
  const definitionsFile = join(sharedSettings, GATEWAY_DEFINITIONS_FILE);
  chmodSync(definitionsFile, 0o000);
  hello = {};
  settings = startSettings();
  await settings.reconcile();
  runtime = startRuntime();
  expect(settings.gatewayDefinitionsUnavailable()).toBe(true);
  expect(settings.snapshot().settings?.providerDefinitions?.some((d) => d.id === gateway.id)).toBe(
    false,
  );
  const before = deliveries.length;
  for (let pass = 0; pass < 4; pass += 1) await runtime.reconcile();
  // Paused, not removed: no delivery at all, and the Host keeps its key.
  expect(deliveries.slice(before)).toEqual([]);
  expect(existsSync(keyFile)).toBe(true);
  expect(sha(keyFile)).toBe(keyBefore);

  // The owner fixes the permission and renames the file back WHILE the coordinator runs. It
  // loaded no gateways, so it stays paused: no key withdrawn, and the file is not touched,
  // even across an ordinary settings save.
  const aside = `${definitionsFile}.unreadable`;
  chmodSync(aside, 0o600);
  renameSync(aside, definitionsFile);
  const restoredBytes = sha(definitionsFile);
  for (let pass = 0; pass < 3; pass += 1) await runtime.reconcile();
  const running = settings.snapshot();
  await settings.update({
    expectedRevision: running.revision,
    settings: { appendSystemPrompt: "Edited while the gateways are paused." },
  });
  await settings.reconcile();
  for (let pass = 0; pass < 3; pass += 1) await runtime.reconcile();
  expect(deliveries.slice(before)).toEqual([]);
  expect(sha(keyFile)).toBe(keyBefore);
  expect(sha(definitionsFile)).toBe(restoredBytes);
  expect(settings.gatewayDefinitionsUnavailable()).toBe(true);

  // A restart reads the restored file: the gateway is as it was, with its key.
  hello = {};
  settings = startSettings();
  await settings.reconcile();
  admitted.revision = settings.snapshot().revision;
  runtime = startRuntime();
  expect(settings.gatewayDefinitionsUnavailable()).toBe(false);
  expect(
    settings.snapshot().settings?.providerDefinitions?.find((d) => d.id === gateway.id),
  ).toEqual(gateway);
  expect(settings.snapshot().settings?.appendSystemPrompt).toBe(
    "Edited while the gateways are paused.",
  );
  for (let pass = 0; pass < 4; pass += 1) await runtime.reconcile();
  expect(deliveries.slice(before).filter((delivery) => !delivery.carriesKey)).toEqual([]);
  expect(sha(keyFile)).toBe(keyBefore);
  expect(await hostEntry()).toMatchObject({ status: "ready" });

  // A real removal by the owner still withdraws the key from the Host.
  const current = settings.snapshot();
  await settings.update({
    expectedRevision: current.revision,
    settings: {
      providerDefinitions: current.settings!.providerDefinitions!.map((d) =>
        d.id === gateway.id ? Object.assign(structuredClone(d), { removed: true }) : d,
      ),
    },
  });
  await settings.reconcile();
  admitted.revision = settings.snapshot().revision;
  for (let pass = 0; pass < 4 && existsSync(keyFile); pass += 1) await runtime.reconcile();
  expect(existsSync(keyFile)).toBe(false);
});

test("with the coordinator's gateway key state unreadable, a removal still takes the key off the Host, and says why", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "gateway-state-unreadable-"));
  cleanup.push(() => rm(fixture, { recursive: true, force: true }));
  const paseoHome = join(fixture, "host");
  const stateDir = join(fixture, "coordinator");
  const sharedSettings = join(stateDir, "shared-settings");
  await Promise.all([mkdir(paseoHome), mkdir(sharedSettings, { recursive: true })]);

  const key = randomUUID();
  const stub = express();
  stub.get("/v1/models", (req, res) => {
    if (req.get("Authorization") !== `Bearer ${key}`) return void res.sendStatus(401);
    res.json({ data: [{ id: "demo-model" }] });
  });
  const { address } = await loopback(stub);

  const serverId = "demo-host";
  const installationId = randomUUID();
  const creationId = randomUUID();
  const providerId = `gateway-account-${creationId}`;
  const gateway: InstallationProvider = {
    id: `managed/${creationId}`,
    providerType: "claude",
    bindings: { [serverId]: providerId },
    policy: { label: "Demo gateway" },
    accountSetup: { provider: "gateway", creationId, address },
  };

  // The coordinator's settings, from its journal on disk; a restart reads them again.
  const startSettings = () =>
    new InstallationSettingsService(createSettingsJournal(sharedSettings), [
      new SettingsEnvironmentFake(serverId),
    ]);
  let settings = startSettings();
  await settings.reconcile();
  const base = settings.snapshot();
  await settings.update({
    expectedRevision: base.revision,
    settings: { providerDefinitions: [...(base.settings!.providerDefinitions ?? []), gateway] },
  });
  await settings.reconcile();

  // The Host daemon: config store, key store, gateway catalog and key consumer.
  const admitted = {
    installationId,
    serverId,
    environment: "host" as const,
    revision: settings.snapshot().revision,
  };
  const initial = MutableDaemonConfigSchema.parse({
    mcp: { injectIntoAgents: false },
    sharedProviderPreferences: {
      version: 1,
      revision: 1,
      providers: {},
      legacyProfiles: {},
      installation: admitted,
    },
  });
  const store = new DaemonConfigStore(paseoHome, initial, undefined, {
    installationSettingsReader: {
      read: async () => ({
        ...admitted,
        installationInstructions: "",
        settings: {
          ...readInstallationSettings(initial),
          paidUsage: { mode: "per-account", accounts: {} },
          ...structuredClone(settings.snapshot().settings!),
        },
      }),
    },
  });
  await createGatewayAccount({ paseoHome, store, creationId, name: "Demo gateway", address });
  const hostKeys = createHostKeyStore(paseoHome, { excludeFromBackups: async () => true });
  const manager = new ProviderSnapshotManager({
    logger: createTestLogger(),
    providerOverrides: {
      ...Object.fromEntries(BUILTIN_PROVIDER_IDS.map((id) => [id, { enabled: false }])),
      ...store.get().providers,
    },
    hostKeys,
    gatewayAccountsRoot: gatewayAccountsDirectory(paseoHome),
    gatewaySource: createGatewaySource({
      client: createGatewayClient({ fetch: gatewaySender(fetch) }),
      keys: hostKeys,
    }),
  });
  cleanup.push(async () => manager.destroy());
  const hostEntry = async () => {
    await manager.refreshSettingsSnapshot({ providers: [providerId] });
    return manager.getSnapshot().records.find(({ entry }) => entry.provider === providerId)?.entry;
  };
  const hostPassword = randomUUID();
  const host = express();
  host.use(createRequireBearerMiddleware({ password: await hashDaemonPassword(hostPassword) }));
  host.use(express.json());
  const deliveries: Array<{ carriesKey: boolean }> = [];
  host.use((req, _res, next) => {
    if (req.method === "POST")
      deliveries.push({ carriesKey: JSON.stringify(req.body ?? {}).includes(key) });
    next();
  });
  mountProviderSecretsConsumer(host, { hostKeys, paseoHome, store });
  cleanup.push(async () => detachCleanup());
  const detachCleanup = attachHostKeyCleanup({ store, keys: hostKeys });
  const { endpoint } = await loopback(host);

  const config = InstallationConfigSchema.parse({
    public: {
      version: 1,
      installationId,
      origin: "https://example.test",
      environments: [{ kind: "host", serverId, endpoint, useTls: false }],
    },
    listenPort: 4000,
    webDistDir: fixture,
    stateDir,
    ownerPasswordHash: "$2-fixture",
    hostAgentTokenHash: "a".repeat(64),
    containerAgentTokenHash: "b".repeat(64),
    host: { endpoint, password: hostPassword, launchdService: "gui/501/local.vorteo.demo" },
  });
  let hello = {};
  const connect = async () => ({
    getLastServerInfoMessage: () => hello,
    getProvidersSnapshot: async () => ({
      entries: manager.getSnapshot().records.map(({ entry }) => entry),
    }),
    close: async () => {},
  });
  const warnings: string[] = [];
  const excludeFromBackups = vi.fn(async (_folder: string) => true);
  const startRuntime = () =>
    createProviderSecretsRuntime(config, settings, undefined, {
      warn: (message) => warnings.push(message),
      platform: "darwin",
      excludeFromBackups,
      inspect: async () => ({
        features: { installationSettingsAuthority: true, gatewayKeyDelivery: true },
        providers: {},
      }),
      connect,
    });
  let runtime = startRuntime();
  const ownerPassword = randomUUID();
  // The routes take the runtime once; the owner only saves the key before any restart.
  const ownerApp = express();
  ownerApp.use(
    createRequireBearerMiddleware({ password: await hashDaemonPassword(ownerPassword) }),
  );
  ownerApp.use(express.json());
  mountProviderSecretsRoutes(ownerApp, runtime);
  const ownerOrigin = (await loopback(ownerApp)).address;
  const saved = await fetch(`${ownerOrigin}${PROVIDER_SECRETS_OWNER_ROOT}/set`, {
    method: "POST",
    headers: { Authorization: `Bearer ${ownerPassword}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: "gateway",
      definitionId: gateway.id,
      expectedRevision: settings.snapshot().revision,
      value: key,
    }),
  });
  expect(saved.status).toBe(200);
  await runtime.reconcile();
  const keyFile = join(hostKeyDirectory(paseoHome), `${providerId}.json`);
  expect(await hostEntry()).toMatchObject({ status: "ready" });
  expect(existsSync(keyFile)).toBe(true);

  // The coordinator's own gateway key state becomes unreadable, and it restarts.
  const stateFile = join(fixture, `.vorteo-gateway-keys-${installationId}`, "state.json");
  expect(existsSync(stateFile)).toBe(true);
  // Saving the key marked the folder holding the coordinator's copy out of Time Machine.
  await vi.waitFor(() =>
    expect(excludeFromBackups).toHaveBeenCalledWith(
      join(fixture, `.vorteo-gateway-keys-${installationId}`),
    ),
  );
  expect(new Set(excludeFromBackups.mock.calls.map(([folder]) => folder)).size).toBe(1);
  chmodSync(stateFile, 0o000);
  hello = {};
  runtime = startRuntime();
  await runtime.reconcile();
  expect(warnings.join("\n")).toMatch(
    /Gateway key state could not be loaded \(unreadable or not private\)/,
  );
  expect(warnings.join("\n")).not.toContain(fixture);

  // The owner removes the gateway. The coordinator cannot withdraw the key, but the Host drops
  // it on its next settings change, judged by the installation policy it is admitted against.
  const current = settings.snapshot();
  await settings.update({
    expectedRevision: current.revision,
    settings: {
      providerDefinitions: current.settings!.providerDefinitions!.map((d) =>
        d.id === gateway.id ? Object.assign(structuredClone(d), { removed: true }) : d,
      ),
    },
  });
  await settings.reconcile();
  admitted.revision = settings.snapshot().revision;
  for (let pass = 0; pass < 2; pass += 1) await runtime.reconcile();
  // The coordinator's real projection reaches the Host: the binding of the removed definition is
  // disabled, not deleted, so only the policy says its key must go.
  await store.patchFromClient(
    projectInstallationSettings(settings.snapshot().settings!, serverId, store.get()),
  );
  expect(store.get().providers[providerId]?.enabled).toBe(false);
  expect(store.get().providers[providerId]?.removed).not.toBe(true);
  await vi.waitFor(() => expect(existsSync(keyFile)).toBe(false));
  chmodSync(stateFile, 0o600);
});
