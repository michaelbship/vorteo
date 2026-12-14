import { readInstallationSettings } from "../../server/execution-installation/settings/projection.js";
import type { InstallationSettingsAdmission } from "../../server/execution-installation/settings/admission.js";
import { afterEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { DaemonConfigStore } from "../../server/daemon-config-store.js";
import { loadPersistedConfig } from "../../server/persisted-config.js";
import type { ProviderAccountSupport } from "@getpaseo/plugin/server/provider";
import { createCodexAccount, createGenericAccount } from "./create-account.js";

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
  const store = new DaemonConfigStore(f.paseoHome, initial, undefined, {
    installationSettingsReader: { read: async () => admission },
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
  await expect(upgradeClaudeAccount(input)).resolves.toEqual(created);
  expect(store.get().providers[providerId]).toEqual({
    ...before,
    env: { ...before.env, VORTEO_CLAUDE_SIGN_IN: "full" },
  });
  expect(claudeAccountUpgradedToFullSignIn(home)).toBe(true);
  await expect(upgradeClaudeAccount(input)).resolves.toEqual(created);
  await expect(createClaudeAccount({ ...input, signIn: "full" })).resolves.toEqual(created);
  await expect(createClaudeAccount(input)).rejects.toThrow("already in use");
});

it("creates a missing binding as a full sign-in account when upgrading", async () => {
  const { upgradeClaudeAccount } = await import("./create-account.js");
  const f = fixture();
  const creationId = randomUUID();
  const account = await upgradeClaudeAccount({ ...f, creationId, name: "Claude 2" });
  expect(f.store.get().providers[account.providerId]?.env).toMatchObject({
    CLAUDE_CONFIG_DIR: path.join(f.paseoHome, "claude-accounts", account.providerId),
    VORTEO_CLAUDE_SIGN_IN: "full",
  });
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
