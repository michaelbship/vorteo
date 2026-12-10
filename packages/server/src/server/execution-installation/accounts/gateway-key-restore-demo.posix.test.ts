import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express, { type Express } from "express";
import { afterEach, expect, test } from "vitest";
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
import { createHostKeyStore, hostKeyDirectory } from "../../host-keys/host-key-store.js";
import { InstallationConfigSchema } from "../config.js";
import type { InstallationSettingsAdmission } from "../settings/admission.js";
import { readInstallationSettings } from "../settings/projection.js";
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

test("a key lost in a restore is reported by the Host and delivered again by the coordinator", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "gateway-restore-demo-"));
  cleanup.push(() => rm(fixture, { recursive: true, force: true }));
  const paseoHome = join(fixture, "host");
  const stateDir = join(fixture, "coordinator");
  const outsideSnapshot = join(fixture, "left-out-of-restore");
  await Promise.all([mkdir(paseoHome), mkdir(stateDir), mkdir(outsideSnapshot)]);

  const key = randomUUID();
  const stub = express();
  stub.get("/v1/models", (req, res) => {
    if (req.get("Authorization") !== `Bearer ${key}`) {
      res.sendStatus(401);
      return;
    }
    res.json({ data: [{ id: "demo-model" }] });
  });
  const { address } = await loopback(stub);

  const binding = {
    installationId: randomUUID(),
    serverId: "demo-host",
    environment: "host" as const,
    revision: 1,
  };
  const creationId = randomUUID();
  const providerId = `gateway-account-${creationId}`;
  const definitionId = "demo-gateway";
  const definition: InstallationProvider = {
    id: definitionId,
    providerType: "claude",
    bindings: { [binding.serverId]: providerId },
    policy: { enabled: true, label: "Demo gateway" },
    accountSetup: { provider: "gateway", creationId, address },
  };
  const initial = MutableDaemonConfigSchema.parse({
    mcp: { injectIntoAgents: false },
    sharedProviderPreferences: {
      version: 1,
      revision: 1,
      providers: {},
      legacyProfiles: {},
      installation: binding,
    },
  });
  const settings = { ...readInstallationSettings(initial), providerDefinitions: [definition] };
  const authority: InstallationSettingsAdmission = {
    ...binding,
    installationInstructions: "",
    settings,
  };
  const store = new DaemonConfigStore(paseoHome, initial, undefined, {
    installationSettingsReader: { read: async () => structuredClone(authority) },
  });
  await createGatewayAccount({ paseoHome, store, creationId, name: "Demo gateway", address });

  // The Host daemon's own pieces: key store, gateway catalog and provider snapshot.
  const hostKeys = createHostKeyStore(paseoHome, { excludeFromBackups: async () => true });
  // A restarted daemon starts a new snapshot manager, whose entries begin as loading.
  const startHost = () => {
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
    return manager;
  };
  let providers = startHost();
  async function hostEntry() {
    await providers.refreshSettingsSnapshot({ providers: [providerId] });
    return providers.getSnapshot().records.find(({ entry }) => entry.provider === providerId)
      ?.entry;
  }

  const hostPassword = randomUUID();
  const host = express();
  host.use(createRequireBearerMiddleware({ password: await hashDaemonPassword(hostPassword) }));
  host.use(express.json());
  // A busy Host refuses chosen deliveries, as a timeout or restart would.
  let refuseDeliveries = 0;
  let deliveries = 0;
  host.use((req, res, next) => {
    deliveries += 1;
    if (refuseDeliveries > 0) {
      refuseDeliveries -= 1;
      res.sendStatus(503);
      return;
    }
    next();
  });
  mountProviderSecretsConsumer(host, { hostKeys, paseoHome, store });
  const { endpoint } = await loopback(host);

  // The daemon connection carries only what the coordinator reads: the hello it received and
  // the Host's provider snapshot. A new hello object is a new connection, as after a restart.
  let clock = Date.now();
  let hello = {};
  let snapshotReads = 0;
  const connect = async () => ({
    getLastServerInfoMessage: () => hello,
    getProvidersSnapshot: async () => {
      snapshotReads += 1;
      return { entries: providers.getSnapshot().records.map(({ entry }) => entry) };
    },
    close: async () => {},
  });

  const config = InstallationConfigSchema.parse({
    public: {
      version: 1,
      installationId: binding.installationId,
      origin: "https://example.test",
      environments: [{ kind: "host", serverId: binding.serverId, endpoint, useTls: false }],
    },
    listenPort: 4000,
    webDistDir: fixture,
    stateDir,
    ownerPasswordHash: "$2-fixture",
    hostAgentTokenHash: "a".repeat(64),
    containerAgentTokenHash: "b".repeat(64),
    host: { endpoint, password: hostPassword, launchdService: "gui/501/local.vorteo.demo" },
  });
  const runtime = createProviderSecretsRuntime(
    config,
    { snapshot: () => ({ version: 1, revision: 1, settings, sources: {} }) },
    undefined,
    {
      now: () => new Date(clock),
      inspect: async () => ({
        features: { installationSettingsAuthority: true, gatewayKeyDelivery: true },
        providers: {},
      }),
      connect,
    },
  );

  const ownerPassword = randomUUID();
  const owner = express();
  owner.use(createRequireBearerMiddleware({ password: await hashDaemonPassword(ownerPassword) }));
  owner.use(express.json());
  mountProviderSecretsRoutes(owner, runtime);
  const ownerOrigin = (await loopback(owner)).address;
  async function ownerSet() {
    const response = await fetch(`${ownerOrigin}${PROVIDER_SECRETS_OWNER_ROOT}/set`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ownerPassword}`, "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "gateway", definitionId, expectedRevision: 1, value: key }),
    });
    expect(response.status).toBe(200);
    expect((await response.text()).includes(key)).toBe(false);
  }
  const keyFile = join(hostKeyDirectory(paseoHome), `${providerId}.json`);
  async function loseKeyFile(label: string) {
    // A restore brings back the delivery journal and receipt but not the key folder.
    await rename(keyFile, join(outsideSnapshot, label));
  }

  await ownerSet();
  await runtime.reconcile();
  expect(await hostEntry()).toMatchObject({ status: "ready" });
  console.log("1. Delivered: Host gateway entry is ready.");

  await loseKeyFile("restore");
  hello = {};
  const restored = await hostEntry();
  console.log(
    `2. Restored without the key file: Host entry is ${restored?.status}, ${restored?.errorCode}.`,
  );
  expect(restored).toMatchObject({ status: "error", errorCode: "gateway_key_missing" });

  await runtime.reconcile();
  expect(existsSync(keyFile)).toBe(true);
  const recovered = await hostEntry();
  console.log(`3. Coordinator delivered again on its own: Host entry is ${recovered?.status}.`);
  expect(recovered).toMatchObject({ status: "ready" });

  const readsBefore = snapshotReads;
  for (let pass = 0; pass < 5; pass += 1) await runtime.reconcile();
  console.log(
    `4. Five more passes on the same connection read the Host snapshot ${snapshotReads - readsBefore} times.`,
  );
  expect(snapshotReads).toBe(readsBefore);

  // Without a reconnect, saving the same key again restores it too.
  await loseKeyFile("again");
  expect((await hostEntry())?.errorCode).toBe("gateway_key_missing");
  await ownerSet();
  await runtime.reconcile();
  expect(await hostEntry()).toMatchObject({ status: "ready" });
  console.log("5. Saving the same key again delivered it again: Host entry is ready.");

  // A real restart: a new snapshot manager, still loading, read by the very next pass.
  await loseKeyFile("restart");
  providers = startHost();
  hello = {};
  refuseDeliveries = 1;
  await runtime.reconcile();
  const early = providers.getSnapshot().records.find(({ entry }) => entry.provider === providerId);
  console.log(
    `6. Restarted Host read while its gateway entry was ${early?.entry.status ?? "absent"}.`,
  );
  expect(existsSync(keyFile)).toBe(false);
  const loaded = await hostEntry();
  console.log(`7. Loading finished: Host entry is ${loaded?.status}, ${loaded?.errorCode}.`);
  expect(loaded).toMatchObject({ status: "error", errorCode: "gateway_key_missing" });
  const attemptsBefore = deliveries;
  for (let pass = 0; pass < 8 && !existsSync(keyFile); pass += 1) {
    clock += 60_000;
    await runtime.reconcile();
  }
  console.log(
    `8. The coordinator delivered ${deliveries - attemptsBefore} times; the first was refused and retried.`,
  );
  expect(deliveries - attemptsBefore).toBe(2);
  expect(existsSync(keyFile)).toBe(true);
  expect(await hostEntry()).toMatchObject({ status: "ready" });
  const settled = deliveries;
  for (let pass = 0; pass < 3; pass += 1) {
    clock += 60_000;
    await runtime.reconcile();
  }
  expect(deliveries).toBe(settled);
  console.log("9. Restarted Host is ready again, and later passes deliver nothing more.");
});
