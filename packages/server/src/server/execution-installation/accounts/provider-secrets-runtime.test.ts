import express from "express";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import { ProviderSecretsReadResponseSchema } from "@getpaseo/protocol/provider-secrets";
import type { InstallationConfig } from "../config.js";
import type { InstallationSettingsService } from "../settings/service.js";
import {
  createInstallationSnapshots,
  executeRestore,
  planRestore,
  snapshotSources,
} from "../snapshots.js";
import {
  createGatewayKeyMissingCheck,
  createProviderSecretsRuntime,
} from "./provider-secrets-runtime.js";
import { gatewaySecretStateFile } from "./gateway-secret-state.js";
import { mountProviderSecretsRoutes } from "./provider-secrets-routes.js";
import {
  providerSecretsDeliveryDigest,
  type ProviderSecretsDelivery,
} from "./provider-secrets-delivery.js";

// These cases need POSIX file modes, signals or rename semantics; Windows cannot run them.
const posixTest = test.skipIf(process.platform === "win32");

const KEY = `sk-synthetic-${"d".repeat(32)}`;
const GATEWAY_ADDRESS = "http://127.0.0.1:19110";
const REBIND_ADDRESS = "http://127.0.0.1:19111";
const REPLACEMENT_KEY = "synthetic-replacement-gateway-key";
const OTHER_GATEWAY_ADDRESS = "http://127.0.0.1:19112";
const OTHER_KEY = `sk-synthetic-other-${"e".repeat(28)}`;
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function harness(
  devFeatures: {
    installationSettingsAuthority: boolean;
    providerSecretDelivery: boolean;
    gatewayKeyDelivery?: boolean;
  } = {
    installationSettingsAuthority: true,
    providerSecretDelivery: true,
    gatewayKeyDelivery: true,
  },
  extra: { codexHostRefresh?: boolean } = {},
  gateway = false,
) {
  const fixtureRoot = mkdtempSync(join(tmpdir(), "provider-secrets-runtime-"));
  directories.push(fixtureRoot);
  const stateDir = join(fixtureRoot, "coordinator");
  mkdirSync(stateDir);
  const config = {
    stateDir,
    public: {
      installationId: randomUUID(),
      environments: [
        { serverId: "host", kind: "host" },
        { serverId: "dev", kind: "container" },
      ],
    },
    host: { endpoint: "127.0.0.1:1", password: "synthetic-host-password" },
    container: { endpoint: "127.0.0.1:2", password: "synthetic-dev-password" },
    ...extra,
  } as unknown as InstallationConfig;
  const codexCreation = randomUUID();
  const definitions: InstallationProvider[] = [
    {
      id: "openai",
      providerType: "codex",
      bindings: { host: "openai", dev: "openai" },
      policy: { enabled: true },
    },
    {
      id: "codex-account",
      providerType: "codex",
      accountSetup: { provider: "codex", creationId: codexCreation },
      bindings: {
        host: `codex-account-${codexCreation}`,
        dev: `codex-account-${codexCreation}`,
      },
      policy: { enabled: true },
    },
  ];
  const creationId = randomUUID();
  const gatewayId = `gateway-account-${creationId}`;
  const gatewaySetup = { provider: "gateway", creationId, address: GATEWAY_ADDRESS };
  if (gateway) {
    const gatewayDefinition: InstallationProvider = {
      id: "gateway",
      providerType: "claude",
      bindings: { host: gatewayId, dev: gatewayId },
      policy: { enabled: true },
    };
    Object.assign(gatewayDefinition, { accountSetup: gatewaySetup });
    definitions.push(gatewayDefinition);
  }
  const snapshot = {
    revision: 4,
    settings: {
      providerDefinitions: definitions,
      resourceExclusions: {} as Record<string, { providerIds: string[] }>,
    },
  };
  const settings = {
    snapshot: () => structuredClone(snapshot),
  } as unknown as InstallationSettingsService;
  const deliveries: ProviderSecretsDelivery[] = [];
  const authorizations: string[] = [];
  const copies = new Map<string, { address: string; key: string }>();
  const refuseWithdrawal = new Set<string>();
  // An environment whose daemon is away: its gateway key deliveries fail until it returns.
  const refuseDelivery = new Set<string>();
  const fetchFake = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    authorizations.push(`${String(url)} ${new Headers(init?.headers).get("Authorization")}`);
    const body = JSON.parse(String(init?.body)) as ProviderSecretsDelivery;
    deliveries.push(body);
    if (
      body.kind === "gateway" &&
      body.values.key !== undefined &&
      refuseDelivery.has(body.serverId)
    )
      return new Response(null, { status: 503 });
    if (body.kind === "gateway") {
      if (body.values.key === undefined) {
        if (refuseWithdrawal.has(body.serverId)) return new Response(null, { status: 409 });
        copies.delete(body.serverId);
      } else copies.set(body.serverId, body.values);
    }
    const { values: _values, overwrite: _overwrite, ...scope } = body;
    return Response.json({
      ...scope,
      digest: providerSecretsDeliveryDigest(body),
      phase: "applied",
      conflicts: [],
    });
  });
  let clock = Date.parse("2026-10-22T00:00:00.000Z");
  const reopen = () =>
    createProviderSecretsRuntime(config, settings, undefined, {
      fetch: fetchFake as unknown as typeof fetch,
      inspect: async (kind) => ({
        features:
          kind === "container"
            ? devFeatures
            : {
                installationSettingsAuthority: true,
                providerSecretDelivery: true,
                gatewayKeyDelivery: true,
              },
        providers: {
          openai: { env: {} },
          [gatewayId]: { env: { ANTHROPIC_AUTH_TOKEN: "synthetic-legacy-gateway-token" } },
        },
      }),
      gatewayKeyMissing: async (kind) => !copies.has(kind === "host" ? "host" : "dev"),
      now: () => new Date(clock),
    });
  const runtime = reopen();
  const keyFile = join(
    dirname(stateDir),
    `.vorteo-gateway-keys-${config.public.installationId}`,
    "state.json",
  );
  const app = express();
  app.use(express.json());
  mountProviderSecretsRoutes(app, runtime);
  const server = app.listen(0, "127.0.0.1");
  const call = async (operation: string, body: unknown) => {
    if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("listener unavailable");
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/installation/owner/provider-secrets/${operation}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    return { status: response.status, text: await response.text() };
  };
  return {
    stateDir,
    fixtureRoot,
    config,
    keyFile,
    runtime,
    reopen,
    advanceClock: () => {
      clock += 60_000;
    },
    deliveries,
    authorizations,
    call,
    close: () => server.close(),
    gatewayId,
    gatewaySetup,
    snapshot,
    copies,
    refuseWithdrawal,
    refuseDelivery,
  };
}

posixTest(
  "owner routes store a key once, deliver it to both daemons and never return it",
  async () => {
    const h = harness();
    try {
      const saved = await h.call("set", {
        definitionId: "openai",
        name: "OPENAI_API_KEY",
        value: KEY,
      });
      expect(saved.status).toBe(200);
      expect(saved.text).not.toContain(KEY);
      await h.runtime.reconcile();
      const read = await h.call("read", { definitionId: "openai" });
      expect(read.text).not.toContain(KEY);
      const [status] = ProviderSecretsReadResponseSchema.parse(JSON.parse(read.text)).definitions;
      expect(status).toMatchObject({
        definitionId: "openai",
        ready: true,
        secrets: [{ name: "OPENAI_API_KEY", last4: "dddd", source: "owner" }],
        environments: [
          { serverId: "host", kind: "host", status: "delivered" },
          { serverId: "dev", kind: "container", status: "delivered" },
        ],
      });
      expect(h.deliveries.map((item) => item.serverId).sort()).toEqual(["dev", "host"]);
      expect(h.authorizations.sort()).toEqual([
        "http://127.0.0.1:1/api/installation/provider-secrets Bearer synthetic-host-password",
        "http://127.0.0.1:2/api/installation/provider-secrets Bearer synthetic-dev-password",
      ]);
      const file = join(h.stateDir, "provider-secrets", "state.json");
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(readFileSync(file, "utf8")).toContain(KEY);

      const cleared = await h.call("clear", { definitionId: "openai", name: "OPENAI_API_KEY" });
      expect(JSON.parse(cleared.text).definitions[0].secrets).toEqual([]);
      await h.runtime.reconcile();
      expect(h.deliveries.slice(-2).map((item) => item.values)).toEqual([{}, {}]);
      expect(readFileSync(file, "utf8")).not.toContain(KEY);
    } finally {
      h.close();
    }
  },
);

test("rejects invalid input without echoing it and reports unknown definitions", async () => {
  const h = harness();
  try {
    const invalid = await h.call("set", {
      definitionId: "openai",
      name: "CODEX_HOME",
      value: KEY,
    });
    expect(invalid.status).toBe(400);
    expect(invalid.text).not.toContain(KEY);
    const spaced = await h.call("set", {
      definitionId: "openai",
      name: "OPENAI_API_KEY",
      value: ` ${KEY}`,
    });
    expect(spaced.status).toBe(400);
    expect(spaced.text).not.toContain(KEY);
    expect((await h.call("read", { definitionId: "missing" })).status).toBe(404);
  } finally {
    h.close();
  }
});

test("older Dev daemons are detected by feature flag and Codex accounts ask for per-environment sign-in", async () => {
  const h = harness({ installationSettingsAuthority: true, providerSecretDelivery: false });
  try {
    await h.call("set", { definitionId: "openai", name: "OPENAI_API_KEY", value: KEY });
    await h.runtime.reconcile();
    const read = JSON.parse((await h.call("read", {})).text);
    const [openai, codex] = ProviderSecretsReadResponseSchema.parse(read).definitions;
    expect(openai!.ready).toBe(false);
    expect(openai!.environments[1]).toMatchObject({
      status: "failed",
      message: "Update Dev container to receive shared keys.",
    });
    expect(h.deliveries.map((item) => item.serverId)).toEqual(["host"]);
    expect(codex!.accountSignIn).toEqual({
      provider: "codex",
      synchronized: false,
      environments: [
        { serverId: "host", kind: "host", label: "Host" },
        { serverId: "dev", kind: "container", label: "Dev container" },
      ],
    });
    expect(openai!.accountSignIn).toBeUndefined();
  } finally {
    h.close();
  }
});

test("Codex accounts report no per-environment sign-in once the Host owns Codex sign-in", async () => {
  const h = harness(undefined, { codexHostRefresh: true });
  try {
    const read = JSON.parse((await h.call("read", {})).text);
    const [, codex] = ProviderSecretsReadResponseSchema.parse(read).definitions;
    expect(codex!.accountSignIn).toBeUndefined();
  } finally {
    h.close();
  }
});

const setGateway = {
  kind: "gateway" as const,
  definitionId: "gateway",
  expectedRevision: 4,
  value: KEY,
};
const readGateway = { kind: "gateway", definitionId: "gateway" };

posixTest(
  "gateway owner writes are revision-bound, address-bound, private and idempotent",
  async () => {
    const h = harness(undefined, {}, true);
    try {
      expect((await h.call("set", { ...setGateway, address: REBIND_ADDRESS })).status).toBe(400);
      expect((await h.call("set", { ...setGateway, expectedRevision: 3 })).status).toBe(409);
      expect(h.deliveries).toEqual([]);
      expect(
        (await h.call("set", { definitionId: "gateway", name: "ANTHROPIC_AUTH_TOKEN", value: KEY }))
          .status,
      ).toBe(404);
      await h.runtime.reconcile();
      expect(h.deliveries).toEqual([]);
      const absent = await h.call("read", readGateway);
      expect(JSON.parse(absent.text).definitions[0]).toMatchObject({ secrets: [], ready: false });

      const saved = await h.call("set", setGateway);
      expect(saved.status).toBe(200);
      expect(saved.text).not.toContain(KEY);
      await h.runtime.reconcile();
      const read = await h.call("read", readGateway);
      expect(read.text).not.toContain(KEY);
      const [status] = ProviderSecretsReadResponseSchema.parse(JSON.parse(read.text)).definitions;
      expect(status).toMatchObject({
        ready: true,
        secrets: [{ name: "GATEWAY_API_KEY", last4: null, source: "owner" }],
        environments: [
          { serverId: "host", status: "delivered" },
          { serverId: "dev", status: "excluded" },
        ],
      });
      expect(
        h.deliveries.some(
          (delivery) =>
            delivery.kind === "gateway" &&
            delivery.serverId === "dev" &&
            delivery.values.key !== undefined,
        ),
      ).toBe(false);
      const first = h.deliveries.find((delivery) => delivery.kind === "gateway");
      expect(first).toMatchObject({
        values: { address: GATEWAY_ADDRESS, key: KEY },
        overwrite: [],
      });
      expect((await h.call("set", setGateway)).status).toBe(200);
      await h.runtime.reconcile();
      h.copies.delete("host");
      await h.runtime.reconcile();
      expect(h.copies.get("host")).toEqual({ address: GATEWAY_ADDRESS, key: KEY });
      const gatewayMessages = h.deliveries.filter((delivery) => delivery.kind === "gateway");
      expect(new Set(gatewayMessages.map((delivery) => delivery.revision))).toEqual(
        new Set([first?.revision]),
      );
      expect(gatewayMessages.findLast((delivery) => delivery.serverId === "host")).toEqual(first);
      expect(statSync(h.keyFile).mode & 0o777).toBe(0o600);
    } finally {
      h.close();
    }
  },
);

posixTest("an address edit withdraws the Host copy before sending a replacement", async () => {
  const h = harness(undefined, {}, true);
  try {
    expect((await h.call("set", setGateway)).status).toBe(200);
    await h.runtime.reconcile();
    expect(h.copies.get("dev")).toBeUndefined();
    h.snapshot.revision = 5;
    h.gatewaySetup.address = REBIND_ADDRESS;
    h.refuseWithdrawal.add("host");
    await h.runtime.invalidateGatewayAddress("gateway", GATEWAY_ADDRESS, 5);
    expect(h.runtime.gatewayAddressWithdrawalComplete("gateway", "host", h.gatewayId)).toBe(false);
    const noKey = await h.call("read", readGateway);
    expect(JSON.parse(noKey.text).definitions[0]).toMatchObject({ secrets: [], ready: false });
    expect(
      (await h.call("set", { ...setGateway, expectedRevision: 5, value: REPLACEMENT_KEY })).status,
    ).toBe(200);
    await h.runtime.reconcile();
    const blocked = h.deliveries.filter(
      (delivery) => delivery.kind === "gateway" && delivery.policyRevision === 5,
    );
    expect(
      blocked
        .filter((delivery) => delivery.serverId === "host")
        .every((delivery) => !delivery.values.key),
    ).toBe(true);
    expect(h.runtime.gatewayAddressWithdrawalComplete("gateway", "host", h.gatewayId)).toBe(false);
    h.refuseWithdrawal.delete("host");
    h.advanceClock();
    await h.runtime.reconcile();
    const current = h.deliveries.filter(
      (delivery) => delivery.kind === "gateway" && delivery.policyRevision === 5,
    );
    const hostRevocation = current.find(
      (delivery) => delivery.serverId === "host" && !delivery.values.key,
    );
    const hostReplacement = current.find(
      (delivery) => delivery.serverId === "host" && delivery.values.key === REPLACEMENT_KEY,
    );
    expect(hostRevocation).toBeDefined();
    expect(hostReplacement).toBeDefined();
    expect(hostReplacement!.revision).toBeGreaterThan(hostRevocation!.revision);
    expect(hostReplacement!.values.address).toBe(REBIND_ADDRESS);
    expect(h.copies.get("host")).toEqual({ address: REBIND_ADDRESS, key: REPLACEMENT_KEY });
    expect(h.copies.get("dev")).toBeUndefined();
    expect(h.runtime.gatewayAddressWithdrawalComplete("gateway", "host", h.gatewayId)).toBe(true);
  } finally {
    h.close();
  }
});

interface GatewayRecord {
  definitionId: string;
  policyRevision: number;
  secrets: Record<string, { value: string }>;
  targets: Array<{
    serverId: string;
    applied: boolean;
    excluded?: boolean;
    gatewayWithdrawal?: boolean;
  }>;
  gateway?: { keyRevision?: number; fenceRevision?: number };
}

posixTest(
  "a settings revision change with the gateways unchanged re-stamps their records and re-delivers each key once",
  async () => {
    const h = harness(undefined, {}, true);
    // A second gateway in the same catalog, with its own key and binding.
    const otherCreation = randomUUID();
    const otherProvider = `gateway-account-${otherCreation}`;
    const other: InstallationProvider = {
      id: "gateway-2",
      providerType: "claude",
      bindings: { host: otherProvider, dev: otherProvider },
      policy: { enabled: true },
    };
    Object.assign(other, {
      accountSetup: {
        provider: "gateway",
        creationId: otherCreation,
        address: OTHER_GATEWAY_ADDRESS,
      },
    });
    h.snapshot.settings.providerDefinitions.push(other);
    const digest = (value: string | undefined) =>
      createHash("sha256").update(String(value)).digest("hex");
    const ownKey: Record<string, string> = { gateway: KEY, "gateway-2": OTHER_KEY };
    const ownProvider: Record<string, string> = {
      gateway: h.gatewayId,
      "gateway-2": otherProvider,
    };
    const records = () => JSON.parse(readFileSync(h.keyFile, "utf8")) as GatewayRecord[];
    const record = (list: GatewayRecord[], id: string) =>
      list.find((item) => item.definitionId === id)!;
    const sinceThen = (from: number) =>
      h.deliveries.slice(from).filter((delivery) => delivery.kind === "gateway");
    try {
      expect((await h.call("set", setGateway)).status).toBe(200);
      expect(
        (await h.call("set", { ...setGateway, definitionId: "gateway-2", value: OTHER_KEY }))
          .status,
      ).toBe(200);
      await h.runtime.reconcile();
      const before = records();

      // An owner save of any other setting commits a new settings revision; the gateway policy
      // revision is that settings revision, while both gateway definitions stay unchanged.
      const atBump = h.deliveries.length;
      h.snapshot.revision = 5;
      await h.runtime.reconcile();
      const after = records();
      for (const id of ["gateway", "gateway-2"]) {
        expect(record(before, id).policyRevision).toBe(4);
        expect(record(after, id).policyRevision).toBe(5);
        expect(record(after, id).gateway?.keyRevision).toBe(
          record(before, id).gateway?.keyRevision,
        );
        expect(record(after, id).gateway?.fenceRevision).toBeUndefined();
        expect(digest(record(after, id).secrets.GATEWAY_API_KEY?.value)).toBe(digest(ownKey[id]));
        expect(
          record(after, id).targets.find((target) => target.serverId === "host"),
        ).toMatchObject({ applied: true, excluded: false });
        expect(record(after, id).targets.find((target) => target.serverId === "dev")).toMatchObject(
          { applied: true, excluded: true },
        );
      }
      const redelivered = sinceThen(atBump);
      const hostRedelivered = redelivered.filter((delivery) => delivery.serverId === "host");
      const devRedelivered = redelivered.filter((delivery) => delivery.serverId === "dev");
      // Host gets each gateway's key once at the new revision; Dev never receives a key.
      expect(hostRedelivered.every((delivery) => delivery.values.key !== undefined)).toBe(true);
      expect(devRedelivered.every((delivery) => delivery.values.key === undefined)).toBe(true);
      expect(redelivered.every((delivery) => delivery.policyRevision === 5)).toBe(true);
      expect(
        hostRedelivered.map((delivery) => `${delivery.definitionId}:${delivery.serverId}`).sort(),
      ).toEqual(["gateway-2:host", "gateway:host"]);
      for (const delivery of hostRedelivered) {
        expect(digest(delivery.values.key)).toBe(digest(ownKey[delivery.definitionId]));
        expect(delivery.providerId).toBe(ownProvider[delivery.definitionId]);
      }

      // A second reconcile at the same revision does nothing.
      const settled = readFileSync(h.keyFile, "utf8");
      const atSettled = h.deliveries.length;
      await h.runtime.reconcile();
      expect(h.deliveries.length).toBe(atSettled);
      expect(readFileSync(h.keyFile, "utf8")).toBe(settled);

      // A revision change while the Host is away: its re-delivery stays pending and is retried,
      // never dropped and never turned into a withdrawal; Dev stays excluded and gets no keys.
      h.refuseDelivery.add("host");
      const atAway = h.deliveries.length;
      h.snapshot.revision = 6;
      await h.runtime.reconcile();
      h.advanceClock();
      await h.runtime.reconcile();
      const away = records();
      for (const id of ["gateway", "gateway-2"]) {
        expect(record(away, id).policyRevision).toBe(6);
        expect(digest(record(away, id).secrets.GATEWAY_API_KEY?.value)).toBe(digest(ownKey[id]));
        const host = record(away, id).targets.find((target) => target.serverId === "host")!;
        expect(host.applied).toBe(false);
        expect(host.gatewayWithdrawal).toBeFalsy();
        const dev = record(away, id).targets.find((target) => target.serverId === "dev")!;
        expect(dev.excluded).toBe(true);
      }
      const hostAttempts = sinceThen(atAway).filter((delivery) => delivery.serverId === "host");
      expect(hostAttempts.length).toBeGreaterThanOrEqual(4); // both gateways, tried and retried
      h.refuseDelivery.delete("host");
      h.advanceClock();
      await h.runtime.reconcile();
      for (const id of ["gateway", "gateway-2"])
        expect(record(records(), id).targets.every((target) => target.applied)).toBe(true);
      const landed = sinceThen(atAway).filter((delivery) => delivery.serverId === "host");
      expect(landed.every((delivery) => delivery.values.key !== undefined)).toBe(true);
      for (const delivery of landed)
        expect(digest(delivery.values.key)).toBe(digest(ownKey[delivery.definitionId]));
      expect(
        sinceThen(atAway)
          .filter((delivery) => delivery.serverId === "dev")
          .every((delivery) => delivery.values.key === undefined),
      ).toBe(true);
    } finally {
      h.close();
    }
  },
);

posixTest("a later edit back to a previous address never revives its old key", async () => {
  const h = harness(undefined, {}, true);
  try {
    expect((await h.call("set", setGateway)).status).toBe(200);
    await h.runtime.reconcile();
    h.snapshot.revision = 6;
    h.gatewaySetup.address = GATEWAY_ADDRESS;
    // Deliver the two committed mutation notifications out of order.
    await h.runtime.invalidateGatewayAddress("gateway", REBIND_ADDRESS, 6);
    await h.runtime.invalidateGatewayAddress("gateway", GATEWAY_ADDRESS, 5);
    await h.runtime.reconcile();
    expect(h.copies.size).toBe(0);
    const current = h.deliveries.filter((delivery) => delivery.policyRevision === 6);
    expect(current.length).toBeGreaterThanOrEqual(1);
    expect(current.some((delivery) => delivery.serverId === "host")).toBe(true);
    expect(current.every((delivery) => delivery.kind === "gateway" && !delivery.values.key)).toBe(
      true,
    );
    expect(h.runtime.gatewayAddressWithdrawalComplete("gateway", "host", h.gatewayId)).toBe(true);
  } finally {
    h.close();
  }
});

posixTest(
  "gateway exclusion and removal withdraw the Host copy and actively withdraw any stale Dev copy",
  async () => {
    const h = harness(undefined, {}, true);
    try {
      expect((await h.call("set", setGateway)).status).toBe(200);
      await h.runtime.reconcile();
      expect(h.copies.get("host")).toEqual({ address: GATEWAY_ADDRESS, key: KEY });
      expect(h.copies.get("dev")).toBeUndefined();

      // Simulate a stale Dev gateway copy recorded by an earlier coordinator release before this cut.
      h.copies.set("dev", { address: GATEWAY_ADDRESS, key: KEY });
      const raw = JSON.parse(readFileSync(h.keyFile, "utf8")) as GatewayRecord[];
      const devTarget = raw[0]!.targets.find((target) => target.serverId === "dev")!;
      devTarget.excluded = false;
      devTarget.applied = true;
      writeFileSync(h.keyFile, JSON.stringify(raw, null, 2), { mode: 0o600 });
      await h.reopen().reconcile();
      expect(h.copies.get("dev")).toBeUndefined();
      expect(
        h.deliveries.some(
          (delivery) =>
            delivery.kind === "gateway" &&
            delivery.serverId === "dev" &&
            delivery.values.key === undefined,
        ),
      ).toBe(true);
      expect(h.copies.get("host")).toEqual({ address: GATEWAY_ADDRESS, key: KEY });

      h.snapshot.revision = 5;
      h.snapshot.settings.resourceExclusions.host = { providerIds: ["gateway"] };
      await h.runtime.reconcile();
      expect(h.copies.get("host")).toBeUndefined();
      expect(
        JSON.parse((await h.call("read", readGateway)).text).definitions[0].environments[0],
      ).toMatchObject({ status: "excluded" });

      h.snapshot.revision = 6;
      h.snapshot.settings.providerDefinitions = h.snapshot.settings.providerDefinitions.filter(
        (item) => item.id !== "gateway",
      );
      await h.runtime.reconcile();
      expect(h.copies.size).toBe(0);
      expect((await h.call("read", readGateway)).status).toBe(404);
    } finally {
      h.close();
    }
  },
);

posixTest(
  "installation snapshots omit canonical gateway keys and a same-host restore preserves the current key",
  async () => {
    const h = harness(undefined, {}, true);
    try {
      expect((await h.call("set", setGateway)).status).toBe(200);
      await h.runtime.reconcile();
      const deploymentFile = join(h.fixtureRoot, "coordinator.json");
      const settingsMarker = join(h.stateDir, "settings-marker");
      writeFileSync(deploymentFile, "{}");
      writeFileSync(settingsMarker, "before snapshot");
      const snapshots = createInstallationSnapshots({
        root: join(h.fixtureRoot, "snapshots"),
        sources: () => snapshotSources(h.config, deploymentFile),
        ports: {
          now: () => new Date("2026-12-09T00:00:00Z"),
          exportDocker: async () => undefined,
          importDocker: async () => undefined,
        },
      });
      const saved = await snapshots.take({ reason: "owner" });
      const archive = join(snapshots.root, saved.id);
      const files = readdirSync(archive, { recursive: true })
        .map((name) => join(archive, String(name)))
        .filter((file) => statSync(file).isFile());
      expect(files.some((file) => readFileSync(file, "utf8").includes(KEY))).toBe(false);

      expect((await h.call("set", { ...setGateway, value: REPLACEMENT_KEY })).status).toBe(200);
      await h.runtime.reconcile();
      writeFileSync(settingsMarker, "after snapshot");
      const parts = snapshots.storedParts(saved);
      const noop = async () => undefined;
      await executeRestore({
        restoreId: randomUUID(),
        parts,
        steps: planRestore(parts, false),
        ports: {
          services: { stop: noop, start: noop, restart: noop },
          snapshot: { importDocker: noop },
          verifyCoordinator: noop,
          progress: () => undefined,
        },
      });
      expect(readFileSync(settingsMarker, "utf8")).toBe("before snapshot");
      expect(readFileSync(h.keyFile, "utf8")).toContain(REPLACEMENT_KEY);
      expect(readFileSync(h.keyFile, "utf8")).not.toContain(KEY);
      h.copies.clear();
      await h.reopen().reconcile();
      expect(h.copies.get("host")).toEqual({ address: GATEWAY_ADDRESS, key: REPLACEMENT_KEY });
    } finally {
      h.close();
    }
  },
);

test("gateway keys are delivered strictly to Host and never sent to Dev even with gateway capabilities", async () => {
  const h = harness(
    {
      installationSettingsAuthority: true,
      providerSecretDelivery: true,
      gatewayKeyDelivery: true,
    },
    {},
    true,
  );
  try {
    expect((await h.call("set", setGateway)).status).toBe(200);
    await h.runtime.reconcile();
    expect(
      h.deliveries
        .filter((delivery) => delivery.kind === "gateway" && delivery.values.key !== undefined)
        .map((delivery) => delivery.serverId),
    ).toEqual(["host"]);
    const status = JSON.parse((await h.call("read", readGateway)).text).definitions[0];
    expect(status.environments[1]).toMatchObject({
      serverId: "dev",
      status: "excluded",
    });
  } finally {
    h.close();
  }
});

posixTest(
  "the private gateway state refuses a sibling inside another snapshot source",
  async () => {
    const h = harness();
    try {
      expect(await gatewaySecretStateFile(h.config)).toEqual(
        expect.stringContaining(`.vorteo-gateway-keys-${h.config.public.installationId}`),
      );
      const insideHostHome = {
        ...h.config,
        deployment: {
          installRoot: h.fixtureRoot,
          sourceDirectory: join(h.fixtureRoot, "source"),
          hostHome: h.fixtureRoot,
        },
      };
      expect(await gatewaySecretStateFile(insideHostHome)).toBeNull();
    } finally {
      h.close();
    }
  },
);

posixTest(
  "re-entering a key after migration advances past the retained daemon receipt",
  async () => {
    const h = harness(undefined, {}, true);
    try {
      expect((await h.call("set", setGateway)).status).toBe(200);
      await h.runtime.reconcile();
      const previous = h.deliveries.findLast((delivery) => delivery.serverId === "host");
      expect(previous).toBeDefined();
      rmSync(h.keyFile);
      h.copies.clear();
      h.advanceClock();
      const migrated = h.reopen();
      await migrated.setGateway({ ...setGateway, value: REPLACEMENT_KEY });
      await migrated.reconcile();
      const current = h.deliveries.findLast((delivery) => delivery.serverId === "host");
      expect(current!.revision).toBeGreaterThan(previous!.revision);
      expect(current!.values).toEqual({ address: GATEWAY_ADDRESS, key: REPLACEMENT_KEY });
    } finally {
      h.close();
    }
  },
);

posixTest("a malformed gateway definition does not stop ordinary key sync", async () => {
  const h = harness();
  try {
    const malformed: InstallationProvider = {
      id: "broken-gateway",
      providerType: "claude",
      bindings: { host: "gateway-account-broken" },
      policy: { enabled: true },
    };
    Object.assign(malformed, {
      accountSetup: { provider: "gateway", creationId: randomUUID(), address: "not an address" },
    });
    h.snapshot.settings.providerDefinitions.push(malformed);
    const saved = await h.call("set", {
      definitionId: "openai",
      name: "OPENAI_API_KEY",
      value: KEY,
    });
    expect(saved.status).toBe(200);
    await h.runtime.reconcile();
    const read = await h.call("read", {});
    expect(read.status).toBe(200);
    const statuses = ProviderSecretsReadResponseSchema.parse(JSON.parse(read.text)).definitions;
    expect(statuses.find((status) => status.definitionId === "openai")).toMatchObject({
      ready: true,
    });
    expect(statuses.some((status) => status.definitionId === "broken-gateway")).toBe(false);
  } finally {
    h.close();
  }
});

test("the missing-key check waits for loading entries and retries until a delivery succeeds", async () => {
  let hello: object | null = null;
  let reads = 0;
  let clock = 0;
  let entries: Array<{ provider: string; status: string; errorCode?: string }> = [];
  const check = createGatewayKeyMissingCheck(
    async () => ({
      getLastServerInfoMessage: () => hello,
      getProvidersSnapshot: async () => {
        reads += 1;
        return { entries };
      },
      close: async () => {},
    }),
    () => clock,
  );
  // Not connected yet: nothing is read and nothing is reported.
  expect(await check.missing("host", "gateway-a")).toBe(false);
  expect(reads).toBe(0);

  // A restarted daemon answers while its providers are still loading: not kept.
  hello = {};
  entries = [{ provider: "gateway-a", status: "loading" }];
  expect(await check.missing("host", "gateway-a")).toBe(false);
  expect(await check.missing("host", "gateway-a")).toBe(false);
  expect(reads).toBe(1);
  entries = [{ provider: "gateway-a", status: "error", errorCode: "gateway_key_missing" }];
  clock += 5_000;
  expect(await check.missing("host", "gateway-a")).toBe(true);
  expect(reads).toBe(2);

  // A failed delivery is retried after its backoff, without reading again.
  expect(await check.missing("host", "gateway-a")).toBe(false);
  clock += 5_000;
  expect(await check.missing("host", "gateway-a")).toBe(true);
  clock += 5_000;
  expect(await check.missing("host", "gateway-a")).toBe(false);
  clock += 5_000;
  expect(await check.missing("host", "gateway-a")).toBe(true);
  expect(reads).toBe(2);

  // Handled only once the delivery succeeds.
  check.delivered("host", "gateway-a");
  clock += 60_000;
  expect(await check.missing("host", "gateway-a")).toBe(false);
  expect(reads).toBe(2);

  // A new connection, as after a restart or restore, is read again.
  hello = {};
  entries = [];
  expect(await check.missing("host", "gateway-a")).toBe(false);
  expect(reads).toBe(3);
});
