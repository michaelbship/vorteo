import { readInstallationSettings } from "../../server/execution-installation/settings/projection.js";
import type { InstallationSettingsAdmission } from "../../server/execution-installation/settings/admission.js";
import { afterEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  MutableDaemonConfigSchema,
  SessionInboundMessageSchema,
} from "@getpaseo/protocol/messages";
import { DaemonConfigStore } from "../../server/daemon-config-store.js";
import { loadPersistedConfig, savePersistedConfig } from "../../server/persisted-config.js";
import { ProviderOverrideSchema } from "@getpaseo/protocol/provider-config";
import type { ProviderAccountSupport } from "@getpaseo/plugin/server/provider";
import { createHostKeyStore, hostKeyFile } from "../../server/host-keys/host-key-store.js";
import {
  createCodexAccount,
  createGatewayAccount,
  createGenericAccount,
} from "./create-account.js";
import { claudeGatewayEnvironment } from "../../server/agent/providers/claude/gateway-auth.js";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});
function fixture() {
  const paseoHome = mkdtempSync(path.join(tmpdir(), "codex-accounts-"));
  homes.push(paseoHome);
  const initial = MutableDaemonConfigSchema.parse({
    mcp: { injectIntoAgents: false },
    providers: {
      primary: { extends: "codex", label: "Primary", env: { CODEX_HOME: "/existing/home" } },
    },
    agentProfiles: [{ id: "preset", name: "Existing", provider: "primary" }],
  });
  return { paseoHome, store: new DaemonConfigStore(paseoHome, initial) };
}

it("persists distinct account homes without touching existing providers or presets", async () => {
  const f = fixture();
  const before = f.store.get();
  const first = await createCodexAccount({ ...f, creationId: randomUUID(), name: " Work " });
  const second = await createCodexAccount({ ...f, creationId: randomUUID(), name: "Personal" });
  const providers = f.store.get().providers;
  expect(first.name).toBe("Work");
  expect(providers[first.providerId]).toEqual({
    extends: "codex",
    label: "Work",
    enabled: true,
    env: { CODEX_HOME: path.join(f.paseoHome, "codex-accounts", first.providerId) },
  });
  expect(providers[first.providerId].env).not.toEqual(providers[second.providerId].env);
  expect(providers.primary).toEqual(before.providers.primary);
  expect(f.store.get().agentProfiles).toEqual(before.agentProfiles);
  expect(loadPersistedConfig(f.paseoHome).agents?.providers?.[first.providerId]).toEqual(
    providers[first.providerId],
  );
});

it("reconciles retries after reopening the store without allocating another account", async () => {
  const f = fixture();
  const creationId = randomUUID();
  const first = await createCodexAccount({ ...f, creationId, name: "Work" });
  const reopened = new DaemonConfigStore(f.paseoHome, f.store.get());
  await expect(
    createCodexAccount({ ...f, store: reopened, creationId, name: "Changed after timeout" }),
  ).resolves.toEqual(first);
  expect(Object.keys(reopened.get().providers)).toHaveLength(2);
});

it("rejects blank names, traversal identifiers, and conflicting configurations", async () => {
  const f = fixture();
  await expect(createCodexAccount({ ...f, creationId: randomUUID(), name: "  " })).rejects.toThrow(
    "account name",
  );
  await expect(
    createCodexAccount({ ...f, creationId: "../../existing", name: "Work" }),
  ).rejects.toThrow();
  const creationId = randomUUID();
  const providerId = `codex-account-${creationId}`;
  f.store.patch({
    providers: {
      [providerId]: { extends: "codex", label: "Existing", env: { CODEX_HOME: "/another/home" } },
    },
  });
  await expect(createCodexAccount({ ...f, creationId, name: "Work" })).rejects.toThrow(
    "already in use",
  );
  expect(f.store.get().providers[providerId].env).toEqual({ CODEX_HOME: "/another/home" });
});

it("persists isolated Claude account directories and reconciles retries without changing existing accounts", async () => {
  const { createClaudeAccount } = await import("./create-account.js");
  const f = fixture();
  const before = f.store.get();
  const creationId = randomUUID();
  const first = await createClaudeAccount({ ...f, creationId, name: " Claude Work " });
  const second = await createClaudeAccount({
    ...f,
    creationId: randomUUID(),
    name: "Claude Personal",
  });
  const providers = f.store.get().providers;
  expect(first.name).toBe("Claude Work");
  expect(providers[first.providerId]).toMatchObject({
    extends: "claude",
    label: "Claude Work",
    enabled: true,
    env: {
      CLAUDE_CONFIG_DIR: path.join(f.paseoHome, "claude-accounts", first.providerId),
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_AUTH_TOKEN: "",
      CLAUDE_CODE_OAUTH_TOKEN: "",
      CLAUDE_CODE_USE_BEDROCK: "0",
      CLAUDE_CODE_USE_VERTEX: "0",
      CLAUDE_CODE_USE_FOUNDRY: "0",
    },
  });
  expect(providers[first.providerId].env).not.toEqual(providers[second.providerId].env);
  expect(providers.primary).toEqual(before.providers.primary);
  expect(f.store.get().agentProfiles).toEqual(before.agentProfiles);
  const reopened = new DaemonConfigStore(f.paseoHome, f.store.get());
  await expect(
    createClaudeAccount({ ...f, store: reopened, creationId, name: "Retry" }),
  ).resolves.toEqual(first);
  expect(loadPersistedConfig(f.paseoHome).agents?.providers?.[first.providerId]).toEqual(
    providers[first.providerId],
  );
});

it("creates only catalog-approved local bindings and applies canonical policy without copying credentials", async () => {
  const f = fixture();
  const binding = {
    installationId: randomUUID(),
    serverId: "host",
    environment: "host" as const,
    revision: 1,
  };
  const initial = MutableDaemonConfigSchema.parse({
    ...f.store.get(),
    sharedProviderPreferences: {
      version: 1,
      revision: 1,
      providers: {},
      legacyProfiles: {},
      installation: binding,
    },
  });
  const admission: InstallationSettingsAdmission = {
    ...binding,
    installationInstructions: "",
    settings: { ...readInstallationSettings(initial), providerDefinitions: [] },
  };
  const store = new DaemonConfigStore(f.paseoHome, initial, undefined, {
    installationSettingsReader: { read: async () => admission },
  });
  const creationId = randomUUID();
  const providerId = `codex-account-${creationId}`;
  const input = { paseoHome: f.paseoHome, store, creationId, name: "Local requested name" };
  await expect(createCodexAccount(input)).rejects.toThrow("shared provider catalog");
  expect(store.get().providers[providerId]).toBeUndefined();
  admission.settings.providerDefinitions = [
    {
      id: "pending-other",
      providerType: "codex",
      bindings: { host: "not-created-yet" },
      policy: {},
    },
    {
      id: "new-account",
      providerType: "codex",
      bindings: { host: providerId, container: providerId },
      policy: { label: "Canonical name", enabled: true, disallowedTools: ["WebSearch"] },
    },
  ];
  admission.settings.resourceExclusions.host = {
    terminalProfileIds: [],
    metadataProviderIds: [],
    providerIds: ["new-account"],
  };
  await expect(createCodexAccount(input)).rejects.toThrow("excluded");
  expect(store.get().providers[providerId]).toBeUndefined();
  admission.settings.resourceExclusions = {};
  const created = await createCodexAccount(input);
  expect(created).toEqual({ providerId, name: "Canonical name" });
  expect(store.get().providers[providerId]).toEqual({
    extends: "codex",
    label: "Canonical name",
    enabled: true,
    disallowedTools: ["WebSearch"],
    env: { CODEX_HOME: path.join(f.paseoHome, "codex-accounts", providerId) },
  });
  await expect(createCodexAccount(input)).resolves.toEqual(created);
  expect(store.get().providers.primary).toEqual(initial.providers.primary);
  expect(store.get().providers["not-created-yet"]).toBeUndefined();
});

it("does not recreate a removed account on a delayed setup retry", async () => {
  const f = fixture();
  const creationId = randomUUID();
  const account = await createCodexAccount({ ...f, creationId, name: "Retained account" });
  f.store.patch({ providers: { [account.providerId]: { removed: true, enabled: false } } });
  const before = f.store.get();
  await expect(createCodexAccount({ ...f, creationId, name: "Retry" })).rejects.toThrow(
    "Restore it in Settings",
  );
  expect(f.store.get()).toEqual(before);
});

it("upgrades a setup-token Claude binding in place only after the definition records full sign-in", async () => {
  const { createClaudeAccount, upgradeClaudeAccount } = await import("./create-account.js");
  const { claudeAccountUpgradedToFullSignIn } =
    await import("../../server/agent/providers/claude/setup-token-runtime.js");
  const f = fixture();
  const binding = {
    installationId: randomUUID(),
    serverId: "host",
    environment: "host" as const,
    revision: 1,
  };
  const initial = MutableDaemonConfigSchema.parse({
    ...f.store.get(),
    sharedProviderPreferences: {
      version: 1,
      revision: 1,
      providers: {},
      legacyProfiles: {},
      installation: binding,
    },
  });
  const creationId = randomUUID();
  const providerId = `claude-account-${creationId}`;
  const definition = {
    id: "claude-one",
    providerType: "claude",
    accountSetup: { provider: "claude" as const, creationId } as {
      provider: "claude";
      creationId: string;
      signIn?: "full";
    },
    bindings: { host: providerId },
    policy: { label: "Claude 1", enabled: true },
  };
  const admission: InstallationSettingsAdmission = {
    ...binding,
    installationInstructions: "",
    settings: { ...readInstallationSettings(initial), providerDefinitions: [definition] },
  };
  let settingsRead = Promise.resolve();
  const store = new DaemonConfigStore(f.paseoHome, initial, undefined, {
    installationSettingsReader: {
      read: async () => {
        await settingsRead;
        return admission;
      },
    },
  });
  const input = { paseoHome: f.paseoHome, store, creationId, name: "Claude 1" };
  const created = await createClaudeAccount(input);
  const home = path.join(f.paseoHome, "claude-accounts", providerId);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  // A key delivered by provider secrets must survive the switch.
  store.replaceProviderEnv(providerId, {
    ...(store.get().providers[providerId].env as Record<string, string>),
    EXTRA_TOKEN: "synthetic-extra",
  });
  const before = store.get().providers[providerId];

  await expect(upgradeClaudeAccount(input)).rejects.toThrow("sign-in controls");
  expect(store.get().providers[providerId]).toEqual(before);
  expect(claudeAccountUpgradedToFullSignIn(home)).toBe(false);

  definition.accountSetup.signIn = "full";
  // Two requests that overlap: only the one that switches the binding reports a change. While
  // they wait for the installation's settings, another key is delivered and one is withdrawn:
  // the switch writes the binding as it is by then, not as it was when the request arrived.
  const reading = Promise.withResolvers<void>();
  settingsRead = reading.promise;
  const upgrades = Promise.all([upgradeClaudeAccount(input), upgradeClaudeAccount(input)]);
  await new Promise((resolve) => setImmediate(resolve));
  const delivered: Record<string, string> = {
    ...before.env,
    LATER_TOKEN: "synthetic-later",
  };
  delete delivered.EXTRA_TOKEN;
  store.replaceProviderEnv(providerId, delivered);
  reading.resolve();
  await expect(upgrades).resolves.toEqual([
    { ...created, changed: true },
    { ...created, changed: false },
  ]);
  expect(store.get().providers[providerId]).toEqual({
    ...before,
    env: { ...delivered, VORTEO_CLAUDE_SIGN_IN: "full" },
  });
  expect(claudeAccountUpgradedToFullSignIn(home)).toBe(true);
  // The installation repeats the request on every reconcile pass: a repeat changes nothing.
  await expect(upgradeClaudeAccount(input)).resolves.toEqual({ ...created, changed: false });
  await expect(createClaudeAccount({ ...input, signIn: "full" })).resolves.toEqual(created);
  await expect(createClaudeAccount(input)).rejects.toThrow("already in use");
});

it("clears usage for a real switch only, and retries a failed catalogue from the repeats", async () => {
  const { applyClaudeUpgradeEffects } = await import("./create-account.js");
  const providerId = `claude-account-${randomUUID()}`;
  const calls: string[] = [];
  let failed = false;
  let now = 0;
  const effects = {
    clearUsage: () => calls.push("usage"),
    refreshCatalog: () => calls.push("catalog"),
    catalogFailed: () => failed,
    now: () => now,
  };
  /** The installation repeats the request every few seconds: here, every half minute up to a time. */
  const repeatUntil = (minutes: number) => {
    while (now < minutes * 60_000) {
      now += 30_000;
      applyClaudeUpgradeEffects({ providerId, changed: false }, effects);
    }
  };

  applyClaudeUpgradeEffects({ providerId, changed: true }, effects);
  expect(calls).toEqual(["usage", "catalog"]);
  // A healthy account is left alone.
  repeatUntil(30);
  expect(calls).toEqual(["usage", "catalog"]);

  // A catalogue that failed is tried again after 1, 5, then every 15 minutes, never the usage.
  failed = true;
  repeatUntil(31);
  expect(calls).toEqual(["usage", "catalog"]);
  repeatUntil(31.5);
  expect(calls).toEqual(["usage", "catalog", "catalog"]);
  repeatUntil(36);
  expect(calls).toHaveLength(3);
  repeatUntil(36.5);
  expect(calls).toHaveLength(4);
  repeatUntil(51);
  expect(calls).toHaveLength(4);
  repeatUntil(51.5);
  expect(calls).toEqual(["usage", "catalog", "catalog", "catalog", "catalog"]);

  // An account the installation stopped asking about is forgotten: asked again later, it starts
  // from one minute instead of inheriting the fifteen-minute schedule.
  now += 10 * 60_000;
  repeatUntil(62.5);
  expect(calls).toHaveLength(5);
  repeatUntil(63);
  expect(calls).toHaveLength(6);
});

it("creates a missing binding as a full sign-in account when upgrading", async () => {
  const { createClaudeAccount, upgradeClaudeAccount } = await import("./create-account.js");
  const f = fixture();
  const creationId = randomUUID();
  const account = await upgradeClaudeAccount({ ...f, creationId, name: "Claude 2" });
  expect(account.changed).toBe(true);
  // Another writer that is still creating the same binding leaves the upgrade nothing to change.
  const gate = Promise.withResolvers<void>();
  const slowStore: Parameters<typeof upgradeClaudeAccount>[0]["store"] = {
    get: () => f.store.get(),
    replaceProviderEnv: (...args) => f.store.replaceProviderEnv(...args),
    readInstallationSettingsAuthority: () => f.store.readInstallationSettingsAuthority(),
    createProviderAccountBinding: async (...args) => {
      await gate.promise;
      return f.store.createProviderAccountBinding(...args);
    },
  };
  const raced = { ...f, store: slowStore, creationId: randomUUID(), name: "Claude 3" };
  const creating = createClaudeAccount({ ...raced, signIn: "full" });
  const upgrading = upgradeClaudeAccount(raced);
  await new Promise((resolve) => setImmediate(resolve));
  gate.resolve();
  await creating;
  expect((await upgrading).changed).toBe(false);
  expect(f.store.get().providers[account.providerId]?.env).toMatchObject({
    CLAUDE_CONFIG_DIR: path.join(f.paseoHome, "claude-accounts", account.providerId),
    VORTEO_CLAUDE_SIGN_IN: "full",
  });
});

it("creates a gateway binding with its own folder, the mark, its address and the blanks a launch applies", async () => {
  const f = fixture();
  const creationId = randomUUID();
  const account = await createGatewayAccount({
    ...f,
    creationId,
    name: "Acme gateway",
    address: "https://gw.example.test/v1/",
  });
  const binding = f.store.get().providers[account.providerId];
  expect(binding).toMatchObject({
    extends: "claude",
    label: "Acme gateway",
    enabled: true,
    gateway: {},
    env: {
      ANTHROPIC_BASE_URL: "https://gw.example.test",
      CLAUDE_CONFIG_DIR: path.join(f.paseoHome, "gateway-accounts", account.providerId),
    },
  });
  // Everything a gateway launch pins is already in the binding's own settings, so code that
  // ignores the mark (an older release) has no credential to send to the gateway.
  const keys = createHostKeyStore(f.paseoHome, { excludeFromBackups: async () => true });
  expect(await keys.accounts()).toEqual([]);
  expect(loadPersistedConfig(f.paseoHome).agents?.providers?.[account.providerId]).toEqual(binding);
  await keys.save(account.providerId, { key: "sk-synthetic", address: "https://gw.example.test" });
  const launch = await claudeGatewayEnvironment(
    {
      accountId: account.providerId,
      keys,
      folder: path.join(f.paseoHome, "gateway-accounts", account.providerId),
      keyFile: hostKeyFile(f.paseoHome, account.providerId),
    },
    binding.env as Record<string, string>,
  );
  const pinned = Object.entries(launch.settingsEnv);
  expect(pinned.length).toBeGreaterThan(15);
  // The secure-storage folder is derived from the account's own folder at launch, not stored.
  const { CLAUDE_SECURESTORAGE_CONFIG_DIR: secure, ...stored } = launch.settingsEnv;
  expect(secure).toBe(path.join(String(binding.env?.CLAUDE_CONFIG_DIR), ".vorteo-auth", "secure"));
  for (const [name, value] of Object.entries(stored)) expect(binding.env?.[name]).toBe(value);

  // Plain http to another machine needs the opt-in, which the mark then records.
  await expect(
    createGatewayAccount({
      ...f,
      creationId: randomUUID(),
      name: "Lab",
      address: "http://lab.test",
    }),
  ).rejects.toThrow(/plain http/);
  const lab = await createGatewayAccount({
    ...f,
    creationId: randomUUID(),
    name: "Lab",
    address: "http://lab.test",
    plainHttp: true,
  });
  expect(f.store.get().providers[lab.providerId]).toMatchObject({
    gateway: { plainHttp: true },
    env: {
      CLAUDE_CONFIG_DIR: path.join(f.paseoHome, "gateway-accounts", lab.providerId),
    },
  });
  expect(lab.providerId).not.toBe(account.providerId);
  expect(await keys.accounts()).toEqual([account.providerId]);
  // The same request again is the same account; another address under its id is refused.
  expect(
    await createGatewayAccount({
      ...f,
      creationId,
      name: "Acme gateway",
      address: "https://gw.example.test",
    }),
  ).toEqual(account);
  await expect(
    createGatewayAccount({ ...f, creationId, name: "Acme gateway", address: "https://other.test" }),
  ).rejects.toThrow(/already in use/);
});

it("preserves the first gateway binding across concurrent matching and conflicting creation requests", async () => {
  const f = fixture();
  const creationId = randomUUID();
  const input = { ...f, creationId, name: "First", address: "http://127.0.0.1:19080/v1" };
  const first = createGatewayAccount(input);
  const same = createGatewayAccount({ ...input, name: "Retry", address: "http://127.0.0.1:19080" });
  const differentAddress = createGatewayAccount({ ...input, address: "http://127.0.0.1:19081" });
  const differentConsent = createGatewayAccount({ ...input, plainHttp: true });
  const results = await Promise.allSettled([first, same, differentAddress, differentConsent]);
  const providerId = `gateway-account-${creationId}`;
  const account = { providerId, name: "First" };
  expect(results).toEqual([
    { status: "fulfilled", value: account },
    { status: "fulfilled", value: account },
    {
      status: "rejected",
      reason: expect.objectContaining({ message: expect.stringContaining("already in use") }),
    },
    {
      status: "rejected",
      reason: expect.objectContaining({ message: expect.stringContaining("already in use") }),
    },
  ]);
  const saved = loadPersistedConfig(f.paseoHome).agents?.providers?.[providerId];
  expect(saved).toMatchObject({
    label: "First",
    gateway: {},
    env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:19080" },
  });
  const reopened = new DaemonConfigStore(f.paseoHome, f.store.get());
  await expect(
    createGatewayAccount({ ...input, store: reopened, name: "Retry later" }),
  ).resolves.toEqual(account);
  expect(loadPersistedConfig(f.paseoHome).agents?.providers?.[providerId]).toEqual(saved);
});

it("never revives a removed gateway binding on a retry", async () => {
  const f = fixture();
  const input = {
    ...f,
    creationId: randomUUID(),
    name: "Gateway",
    address: "http://127.0.0.1:19080",
  };
  const { providerId } = await createGatewayAccount(input);
  f.store.patch({ providers: { [providerId]: { removed: true, enabled: false } } });
  const before = f.store.get();
  await expect(createGatewayAccount(input)).rejects.toThrow("Restore it in Settings");
  expect(f.store.get()).toEqual(before);
});

it("admits gateway creation and retries only for a current, unique and included managed binding", async () => {
  const f = fixture();
  const binding = {
    installationId: randomUUID(),
    serverId: "host",
    environment: "host" as const,
    revision: 1,
  };
  const initial = MutableDaemonConfigSchema.parse({
    ...f.store.get(),
    sharedProviderPreferences: {
      version: 1,
      revision: 1,
      providers: {},
      legacyProfiles: {},
      installation: binding,
    },
  });
  const admission: InstallationSettingsAdmission = {
    ...binding,
    installationInstructions: "",
    settings: { ...readInstallationSettings(initial), providerDefinitions: [] },
  };
  const store = new DaemonConfigStore(f.paseoHome, initial, undefined, {
    installationSettingsReader: { read: async () => structuredClone(admission) },
  });
  const creationId = randomUUID();
  const providerId = `gateway-account-${creationId}`;
  const input = {
    paseoHome: f.paseoHome,
    store,
    creationId,
    name: "Requested name",
    address: "https://gw.example.test",
  };
  const definition = {
    id: "new-gateway",
    providerType: "claude",
    accountSetup: { provider: "gateway" as const, creationId, address: input.address },
    bindings: { host: providerId },
    policy: { label: "Catalog name", enabled: true, disallowedTools: ["WebSearch"] },
  };
  await expect(createGatewayAccount(input)).rejects.toThrow("shared provider catalog");
  admission.settings.providerDefinitions = [definition, { ...definition, id: "duplicate" }];
  await expect(createGatewayAccount(input)).rejects.toThrow("shared provider catalog");
  admission.settings.providerDefinitions = [{ ...definition, removed: true }];
  await expect(createGatewayAccount(input)).rejects.toThrow(
    "removed from the shared provider catalog",
  );
  admission.settings.providerDefinitions = [definition];
  const exclusions = {
    host: { terminalProfileIds: [], metadataProviderIds: [], providerIds: [definition.id] },
  };
  admission.settings.resourceExclusions = exclusions;
  await expect(createGatewayAccount(input)).rejects.toThrow("excluded");
  expect(store.get().providers[providerId]).toBeUndefined();

  admission.settings.resourceExclusions = {};
  const outcomes = await Promise.allSettled([
    createGatewayAccount(input),
    createGatewayAccount({ ...input, address: "https://other.example.test" }),
  ]);
  const created = { providerId, name: "Catalog name" };
  expect(outcomes).toEqual([
    { status: "fulfilled", value: created },
    {
      status: "rejected",
      reason: expect.objectContaining({ message: expect.stringContaining("shared definition") }),
    },
  ]);
  expect(store.get().providers[providerId]).toMatchObject({
    label: "Catalog name",
    disallowedTools: ["WebSearch"],
    gateway: {},
    env: { ANTHROPIC_BASE_URL: "https://gw.example.test" },
  });
  await expect(createGatewayAccount(input)).resolves.toEqual(created);

  admission.settings.resourceExclusions = exclusions;
  const before = store.get();
  await expect(createGatewayAccount(input)).rejects.toThrow("excluded");
  expect(store.get()).toEqual(before);
});

it("accepts the key-free binding request and refuses a key on that route", () => {
  const request = {
    type: "provider.gateway.create_account.request",
    requestId: "gateway-binding",
    creationId: randomUUID(),
    name: "Gateway",
    address: "http://127.0.0.1:19080",
  };
  expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
  expect(SessionInboundMessageSchema.safeParse({ ...request, key: "synthetic" }).success).toBe(
    false,
  );
});

it("restores a plain http gateway's approval after a daemon downgrade, write and update", async () => {
  const f = fixture();
  const creationId = randomUUID();
  const input = {
    ...f,
    creationId,
    name: "Example Gateway",
    address: "http://gateway.example.test:4000",
    plainHttp: true,
  };
  const account = await createGatewayAccount(input);
  const providerId = account.providerId;
  const created = loadPersistedConfig(f.paseoHome).agents!.providers![providerId];
  expect(created).toMatchObject({ gateway: { plainHttp: true } });

  // The older daemon's schema has no mark; it loads the entry without it and saves that.
  const persisted = loadPersistedConfig(f.paseoHome);
  persisted.agents!.providers![providerId] = ProviderOverrideSchema.omit({ gateway: true }).parse(
    created,
  );
  savePersistedConfig(f.paseoHome, persisted);

  // The updated daemon restores the mark on load, without the approval.
  const reloaded = loadPersistedConfig(f.paseoHome).agents!.providers!;
  expect(reloaded[providerId]?.gateway).toEqual({});
  const updated = new DaemonConfigStore(
    f.paseoHome,
    MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false }, providers: reloaded }),
  );

  // The coordinator's creation replay carries the approval and restores it.
  await expect(createGatewayAccount({ ...input, store: updated })).resolves.toEqual(account);
  expect(updated.get().providers[providerId]?.gateway).toEqual({ plainHttp: true });
  expect(loadPersistedConfig(f.paseoHome).agents!.providers![providerId]).toEqual(created);

  // A replay without the approval is still refused.
  await expect(
    createGatewayAccount({ ...input, store: updated, plainHttp: false }),
  ).rejects.toThrow(/plain http|already in use/);
});

it("creates generic plugin accounts, supports retry idempotency, and validates options and conflicts", async () => {
  const f = fixture();
  const accountSupport: ProviderAccountSupport = {
    loginMode: "device-code",
    validateOptions(options) {
      if (options?.host !== undefined && typeof options.host !== "string") {
        return { ok: false, error: "Host must be a string." };
      }
      const host = typeof options?.host === "string" ? options.host.trim() : "github.com";
      if (!host) return { ok: false, error: "Enter a host." };
      return { ok: true, value: { host } };
    },
    buildEnv({ accountDir, options }) {
      return {
        COPILOT_HOME: accountDir,
        COPILOT_HOST: typeof options?.host === "string" ? options.host : "github.com",
      };
    },
  };

  await expect(
    createGenericAccount({
      ...f,
      baseProviderId: "copilot",
      creationId: randomUUID(),
      name: "Work",
      options: { host: "   " },
      accountSupport,
    }),
  ).rejects.toThrow("Enter a host.");

  await expect(
    createGenericAccount({
      ...f,
      baseProviderId: "../bad",
      creationId: randomUUID(),
      name: "Work",
      accountSupport,
    }),
  ).rejects.toThrow("Invalid base provider identifier.");

  const creationId = randomUUID();
  const created = await createGenericAccount({
    ...f,
    baseProviderId: "copilot",
    creationId,
    name: " Copilot Work ",
    options: { host: " ghe.example.test " },
    accountSupport,
  });
  const expectedDir = path.join(f.paseoHome, "copilot-accounts", created.providerId);
  expect(created).toEqual({ providerId: `copilot-account-${creationId}`, name: "Copilot Work" });
  expect(f.store.get().providers[created.providerId]).toEqual({
    extends: "copilot",
    label: "Copilot Work",
    enabled: true,
    env: {
      COPILOT_HOME: expectedDir,
      COPILOT_HOST: "ghe.example.test",
    },
  });

  // Retry with matching options reconciles idempotently without changing stored label/env.
  const reopened = new DaemonConfigStore(f.paseoHome, f.store.get());
  await expect(
    createGenericAccount({
      ...f,
      store: reopened,
      baseProviderId: "copilot",
      creationId,
      name: "Renamed on retry",
      options: { host: "ghe.example.test" },
      accountSupport,
    }),
  ).resolves.toEqual(created);

  // Retry with conflicting options or tampered env is rejected.
  await expect(
    createGenericAccount({
      ...f,
      baseProviderId: "copilot",
      creationId,
      name: "Copilot Work",
      options: { host: "other.example.test" },
      accountSupport,
    }),
  ).rejects.toThrow("already in use");

  // Removed account is not recreated on retry.
  f.store.patch({ providers: { [created.providerId]: { removed: true, enabled: false } } });
  await expect(
    createGenericAccount({
      ...f,
      baseProviderId: "copilot",
      creationId,
      name: "Copilot Work",
      options: { host: "ghe.example.test" },
      accountSupport,
    }),
  ).rejects.toThrow("Restore it in Settings");
});

it("keeps the first binding when concurrent creation requests disagree", async () => {
  const fixtureInput = fixture();
  const creationId = randomUUID();
  const accountSupport: ProviderAccountSupport = {
    loginMode: "none",
    buildEnv: ({ accountDir, options }) => ({
      PLUGIN_HOME: accountDir,
      PLUGIN_REGION: String(options?.region),
    }),
  };
  const input = {
    ...fixtureInput,
    creationId,
    baseProviderId: "custom.plugin",
    name: "Plugin Account",
    accountSupport,
  };
  const [winner, conflict] = await Promise.allSettled([
    createGenericAccount({ ...input, options: { region: "east" } }),
    createGenericAccount({ ...input, options: { region: "west" } }),
  ]);
  expect(winner.status).toBe("fulfilled");
  expect(conflict).toMatchObject({
    status: "rejected",
    reason: expect.objectContaining({ message: "This account identifier is already in use." }),
  });
  const providerId = `custom.plugin-account-${creationId}`;
  expect(fixtureInput.store.get().providers[providerId].env?.PLUGIN_REGION).toBe("east");
});

it("uses custom accountSupport.validateEnv when provided for generic account retries", async () => {
  const f = fixture();
  const creationId = randomUUID();
  const providerId = `custom.plugin-account-${creationId}`;
  let providers: Record<
    string,
    {
      extends?: string;
      label?: string;
      enabled?: boolean;
      env?: Record<string, string>;
      removed?: boolean;
    }
  > = {};
  const stubStore = {
    get: () => ({ ...f.store.get(), providers }),
    createProviderAccountBinding: async (
      id: string,
      entry: { extends?: string; label?: string; enabled?: boolean; env?: Record<string, string> },
    ) => {
      providers = { ...providers, [id]: entry };
      return { ...f.store.get(), providers };
    },
  };
  const accountSupport: ProviderAccountSupport = {
    loginMode: "api-key",
    buildEnv: ({ accountDir }) => ({ PLUGIN_HOME: accountDir }),
    validateEnv: (env, { accountDir }) => env.PLUGIN_HOME === accountDir && env.REQUIRED === "yes",
  };
  const created = await createGenericAccount({
    paseoHome: f.paseoHome,
    store: stubStore,
    baseProviderId: "custom.plugin",
    creationId,
    name: "Plugin Account",
    accountSupport,
  });
  expect(created.providerId).toBe(providerId);
  await expect(
    createGenericAccount({
      paseoHome: f.paseoHome,
      store: stubStore,
      baseProviderId: "custom.plugin",
      creationId,
      name: "Plugin Account",
      accountSupport,
    }),
  ).rejects.toThrow("already in use");
  providers[providerId] = {
    ...providers[providerId],
    env: { ...providers[providerId].env, REQUIRED: "yes" },
  };
  await expect(
    createGenericAccount({
      paseoHome: f.paseoHome,
      store: stubStore,
      baseProviderId: "custom.plugin",
      creationId,
      name: "Plugin Account",
      accountSupport,
    }),
  ).resolves.toEqual(created);
});

it("persists antigravity accounts through DaemonConfigStore and awaits async accountSupport hooks", async () => {
  const f = fixture();
  const creationId = randomUUID();
  const accountSupport: ProviderAccountSupport = {
    loginMode: "oauth-code",
    validateOptions: async (options) => {
      const tag = typeof options?.tag === "string" ? options.tag.trim() : "";
      return tag ? { ok: true, value: { tag } } : { ok: false, error: "Tag required." };
    },
    buildEnv: async ({ accountDir, options }) => ({
      HOME: accountDir,
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
      TAG: String(options?.tag ?? ""),
    }),
    validateEnv: async (env, { accountDir, options }) =>
      env.HOME === accountDir &&
      env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === "1" &&
      env.TAG === String(options?.tag ?? ""),
  };

  await expect(
    createGenericAccount({
      ...f,
      baseProviderId: "antigravity",
      creationId,
      name: "Example Work Account",
      options: { tag: "   " },
      accountSupport,
    }),
  ).rejects.toThrow("Tag required.");

  const created = await createGenericAccount({
    ...f,
    baseProviderId: "antigravity",
    creationId,
    name: "Example Work Account",
    options: { tag: " work " },
    accountSupport,
  });
  const expectedDir = path.join(f.paseoHome, "antigravity-accounts", created.providerId);
  expect(created).toEqual({
    providerId: `antigravity-account-${creationId}`,
    name: "Example Work Account",
  });

  const persisted = loadPersistedConfig(f.paseoHome);
  expect(persisted.agents?.providers?.[created.providerId]).toEqual({
    extends: "antigravity",
    label: "Example Work Account",
    enabled: true,
    env: {
      HOME: expectedDir,
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
      TAG: "work",
    },
  });

  // Idempotent retry awaits async validateEnv cleanly, and mismatched options reject.
  await expect(
    createGenericAccount({
      ...f,
      baseProviderId: "antigravity",
      creationId,
      name: "Example Work Account",
      options: { tag: "work" },
      accountSupport,
    }),
  ).resolves.toEqual(created);

  await expect(
    createGenericAccount({
      ...f,
      baseProviderId: "antigravity",
      creationId,
      name: "Example Work Account",
      options: { tag: "personal" },
      accountSupport,
    }),
  ).rejects.toThrow("already in use");
});
