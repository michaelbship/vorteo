import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express, { type Express } from "express";
import { afterEach, expect, test } from "vitest";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { ProviderSecretsReadResponseSchema } from "@getpaseo/protocol/provider-secrets";
import { createGatewayAccount } from "../../../services/provider-login/create-account.js";
import { createRequireBearerMiddleware, hashDaemonPassword } from "../../auth.js";
import { DaemonConfigStore } from "../../daemon-config-store.js";
import { createGatewayClient, gatewaySender } from "../../gateway/gateway-client.js";
import { createGatewaySource } from "../../gateway/gateway-source.js";
import { createHostKeyStore } from "../../host-keys/host-key-store.js";
import { loadPersistedConfig } from "../../persisted-config.js";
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

test("owner saves and rotates a gateway key and the managed Host fetches its new model list", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "managed-gateway-demo-"));
  cleanup.push(() => rm(fixture, { recursive: true, force: true }));
  const paseoHome = join(fixture, "host");
  const stateDir = join(fixture, "coordinator");
  await Promise.all([mkdir(paseoHome), mkdir(stateDir)]);

  const firstKey = randomUUID();
  const secondKey = randomUUID();
  let expectedKey = firstKey;
  let model = "demo-before-rotation";
  const acceptedModels: string[] = [];
  const stub = express();
  stub.get("/v1/models", (req, res) => {
    if (req.get("Authorization") !== `Bearer ${expectedKey}`) {
      res.sendStatus(401);
      return;
    }
    acceptedModels.push(model);
    res.json({ data: [{ id: model }] });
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
  };
  // Simulate the approved coordinator catalog before its typed gateway variant is merged.
  Object.assign(definition, { accountSetup: { provider: "gateway", creationId, address } });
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
  await expect(
    createGatewayAccount({ paseoHome, store, creationId, name: "Demo gateway", address }),
  ).resolves.toEqual({ providerId, name: "Demo gateway" });

  const hostKeys = createHostKeyStore(paseoHome, { excludeFromBackups: async () => true });
  const catalog = createGatewaySource({
    client: createGatewayClient({ fetch: gatewaySender(fetch) }),
    keys: hostKeys,
  });
  const account = { id: providerId, address, plainHttp: false };
  const hostPassword = randomUUID();
  const host = express();
  host.use(createRequireBearerMiddleware({ password: await hashDaemonPassword(hostPassword) }));
  host.use(express.json());
  mountProviderSecretsConsumer(host, { hostKeys, paseoHome, store });
  const { endpoint } = await loopback(host);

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
    {
      snapshot: () => ({ version: 1, revision: 1, settings, sources: {} }),
    },
    undefined,
    {
      inspect: async () => ({
        features: { installationSettingsAuthority: true, gatewayKeyDelivery: true },
        providers: {},
      }),
      gatewayKeyMissing: async () =>
        (await catalog.list(account, { force: false })).outcome === "key_missing",
    },
  );

  const ownerPassword = randomUUID();
  const owner = express();
  owner.use(createRequireBearerMiddleware({ password: await hashDaemonPassword(ownerPassword) }));
  owner.use(express.json());
  mountProviderSecretsRoutes(owner, runtime);
  const ownerOrigin = (await loopback(owner)).address;
  async function ownerRequest(operation: "set" | "read", fields: Record<string, unknown>) {
    const response = await fetch(`${ownerOrigin}${PROVIDER_SECRETS_OWNER_ROOT}/${operation}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ownerPassword}`, "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "gateway", definitionId, ...fields }),
    });
    expect(response.status).toBe(200);
    const body = await response.text();
    // Never attach the returned body or credential to assertion output.
    expect(body.includes(firstKey) || body.includes(secondKey)).toBe(false);
    return ProviderSecretsReadResponseSchema.parse(JSON.parse(body)).definitions[0];
  }

  await ownerRequest("set", { expectedRevision: 1, value: firstKey });
  await runtime.reconcile();
  expect(await ownerRequest("read", {})).toMatchObject({
    ready: true,
    environments: [{ kind: "host", serverId: binding.serverId, status: "delivered" }],
  });
  expect(await catalog.list(account, { force: false })).toEqual({
    outcome: "ok",
    models: ["demo-before-rotation"],
  });

  expectedKey = secondKey;
  model = "demo-after-rotation";
  await ownerRequest("set", { expectedRevision: 1, value: secondKey });
  await runtime.reconcile();
  expect(await ownerRequest("read", {})).toMatchObject({
    ready: true,
    environments: [{ kind: "host", serverId: binding.serverId, status: "delivered" }],
  });
  expect(await catalog.list(account, { force: false })).toEqual({
    outcome: "ok",
    models: ["demo-after-rotation"],
  });
  expect(acceptedModels).toEqual(["demo-before-rotation", "demo-after-rotation"]);
  const persisted = JSON.stringify(loadPersistedConfig(paseoHome));
  expect(persisted.includes(firstKey) || persisted.includes(secondKey)).toBe(false);
});
