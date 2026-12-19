import { expect, test } from "vitest";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import {
  awaitingFirstConnection,
  connectionLabel,
  connectionsNeedingSignIn,
  groupInstallationProviders,
  providerFamilyGroup,
  providerInstallCommand,
  providersNeedingAttention,
  type SignInSource,
  type ProviderDetectionSource,
} from "./shared-providers-model";

test("returns the Antigravity installer for copying and leaves unknown CLIs without a command", () => {
  expect(providerInstallCommand("antigravity")).toBe(
    "curl -fsSL https://antigravity.google/cli/install.sh | bash",
  );
  expect(providerInstallCommand("custom")).toBeUndefined();
});

test("groups duplicate environment runtimes but preserves distinct accounts even with matching names", () => {
  const family = groupInstallationProviders([
    {
      id: "host/default",
      providerType: "codex",
      bindings: { host: "codex" },
      policy: { enabled: true },
    },
    {
      id: "dev/default",
      providerType: "codex",
      bindings: { dev: "codex" },
      policy: { enabled: false },
    },
    {
      id: "account/one",
      providerType: "codex",
      accountId: "one",
      bindings: { host: "first", dev: "second" },
      policy: { label: "Same name" },
    },
    {
      id: "account/two",
      providerType: "codex",
      accountId: "two",
      bindings: { host: "third" },
      policy: { label: "Same name" },
    },
    { id: "retired", providerType: "other", bindings: {}, policy: {}, removed: true },
  ]);
  expect(family).toHaveLength(1);
  expect(family[0].accounts.map((entry) => entry.id)).toEqual([
    "default/codex",
    "account/one",
    "account/two",
  ]);
  expect(family[0].accounts[0].definitions.map((entry) => entry.id)).toEqual([
    "host/default",
    "dev/default",
  ]);
  expect(family[0].enabled).toBe(true);
});

function builtin(type: string, policy: InstallationProvider["policy"] = {}): InstallationProvider {
  return {
    id: `environment/host/${type}`,
    providerType: type,
    bindings: { host: type, dev: type },
    policy,
  };
}

function detection(
  host: Record<string, string> | undefined,
  dev: Record<string, string> = {},
): ProviderDetectionSource[] {
  const entries = (statuses: Record<string, string>) =>
    Object.entries(statuses).map(([provider, status]) => ({ provider, status }));
  return [
    { serverId: "host", kind: "host", entries: host && entries(host) },
    { serverId: "dev", kind: "container", entries: entries(dev) },
  ];
}

test("without an owner choice a provider is on only while the Host reports it ready", () => {
  const families = groupInstallationProviders(
    [builtin("claude"), builtin("codex"), builtin("pi"), builtin("copilot")],
    "active",
    // Codex runs but needs sign-in; Copilot is ready only in Dev; Pi is installed nowhere.
    detection(
      { claude: "ready", codex: "error", pi: "unavailable", copilot: "unavailable" },
      { copilot: "ready" },
    ),
  );
  const state = Object.fromEntries(
    families.map((family) => [family.id, [family.enabled, family.installed]]),
  );
  expect(state).toEqual({
    claude: [true, true],
    codex: [false, true],
    pi: [false, false],
    copilot: [false, true],
  });
});

test("a found sign-in the Host reports signed out is installed but off, and a missing one is not installed", () => {
  const sources: ProviderDetectionSource[] = [
    {
      serverId: "host",
      kind: "host",
      entries: [
        { provider: "claude", status: "unavailable", detected: "signed-out" },
        { provider: "codex", status: "unavailable", detected: "missing" },
        // A check that could not finish proves nothing about the CLI.
        { provider: "pi", status: "unavailable", detected: "check-failed" },
      ],
    },
  ];
  const families = groupInstallationProviders(
    [builtin("claude"), builtin("codex"), builtin("pi")],
    "active",
    sources,
  );
  expect(families.map((family) => [family.id, family.enabled, family.installed])).toEqual([
    ["claude", false, true],
    ["codex", false, false],
    ["pi", false, null],
  ]);
});

test("an installed, signed-out plugin CLI is installed but off, and a missing one is not", () => {
  const grok = {
    id: "plugin/grok-provider/grok",
    providerType: "grok",
    bindings: { host: "grok" },
    policy: { label: "Grok" },
  };
  function family(detected?: "signed-out") {
    const entries = [{ provider: "grok", status: "unavailable", detected }];
    const sources: ProviderDetectionSource[] = [{ serverId: "host", kind: "host", entries }];
    const [result] = groupInstallationProviders([grok], "active", sources);
    return { ...result, group: providerFamilyGroup(result) };
  }
  expect(family("signed-out")).toMatchObject({
    installed: true,
    enabled: false,
  });
  expect(family()).toMatchObject({ group: "available", installed: false, controllable: false });
});

test("an explicit owner choice wins over detection in both directions", () => {
  const families = groupInstallationProviders(
    [builtin("claude", { enabled: false }), builtin("pi", { enabled: true })],
    "active",
    detection({ claude: "ready", pi: "unavailable" }),
  );
  expect(families.map((family) => [family.id, family.enabled, family.installed])).toEqual([
    ["claude", false, true],
    ["pi", true, false],
  ]);
});

test("detection is unknown while a snapshot loads, and off by default meanwhile", () => {
  const [loading] = groupInstallationProviders([builtin("claude")], "active", detection(undefined));
  expect([loading.enabled, loading.installed]).toEqual([false, null]);
  const [checking] = groupInstallationProviders(
    [builtin("claude")],
    "active",
    detection({ claude: "loading" }),
  );
  expect([checking.enabled, checking.installed]).toEqual([false, null]);
});

test("a saved family choice stays reversible through disable, reload, restoration and re-enable", () => {
  const definition: InstallationProvider = {
    ...builtin("codex"),
    accountId: "work",
    policy: { label: "Work", order: 3 },
  };
  const untouched = builtin("pi");
  function familyState(saved: InstallationProvider, status: string | undefined) {
    const families = groupInstallationProviders(
      [saved, untouched],
      "active",
      detection(status === undefined ? undefined : { codex: status, pi: "unavailable" }),
    );
    return families.map((family) => ({
      id: family.id,
      enabled: family.enabled,
      installed: family.installed,
      controllable: family.controllable,
      group: providerFamilyGroup(family),
    }));
  }
  const available = {
    id: "pi",
    enabled: false,
    installed: false,
    controllable: false,
    group: "available",
  };
  expect(familyState(definition, "ready")).toEqual([
    { id: "codex", enabled: true, installed: true, controllable: true, group: "on" },
    available,
  ]);
  const disabled = { ...definition, policy: { ...definition.policy, enabled: false } };
  const off = { id: "codex", enabled: false, installed: false, controllable: true, group: "off" };
  expect(familyState(disabled, "unavailable")).toEqual([off, available]);
  // Recompute from saved definitions with no in-memory history of the ready snapshot.
  expect(familyState(structuredClone(disabled), "unavailable")).toEqual([off, available]);
  expect(familyState(disabled, undefined)[0]).toEqual({ ...off, installed: null });
  const removed = { ...disabled, removed: true };
  expect(familyState(removed, "unavailable")).toEqual([available]);
  const restored = { ...structuredClone(removed), removed: false };
  expect(familyState(restored, "unavailable")).toEqual([off, available]);
  const [family] = groupInstallationProviders(
    [restored],
    "active",
    detection({ codex: "unavailable" }),
  );
  expect(family.accounts[0].definitions).toEqual([restored]);
  expect(restored.bindings).toEqual(definition.bindings);
  expect(restored.accountId).toBe(definition.accountId);
  expect(restored.policy).toEqual({ ...definition.policy, enabled: false });
  // Missing bindings do not erase a saved choice or prove installation.
  expect(familyState({ ...restored, bindings: {} }, "ready")).toEqual([off, available]);
  expect(familyState({ ...definition, bindings: {} }, "ready")[0]).toMatchObject({
    installed: false,
    controllable: false,
    group: "available",
  });
  const enabled = { ...restored, policy: { ...restored.policy, enabled: true } };
  for (const [status, installed] of [
    ["unavailable", false],
    ["loading", null],
    ["ready", true],
  ] as const) {
    expect(familyState(structuredClone(enabled), status)).toEqual([
      { id: "codex", enabled: true, installed, controllable: true, group: "on" },
      available,
    ]);
  }
});

test("needs attention skips failing providers that are off by default", () => {
  const entries = [
    // Missing CLI that the owner never enabled: not attention.
    { provider: "antigravity", status: "error", enabled: true },
    // Installed but not signed in, never enabled by the owner: off, not attention.
    { provider: "codex", status: "error", enabled: true },
    // The owner turned it on, so a failure needs attention.
    { provider: "pi", status: "error", enabled: true },
    // Ready on the Host, failing here: it is on, so it needs attention.
    { provider: "claude", status: "error", enabled: true },
    { provider: "copilot", status: "unavailable", enabled: true },
  ];
  const definitions = [
    builtin("antigravity"),
    builtin("codex"),
    builtin("pi", { enabled: true }),
    builtin("claude"),
    builtin("copilot"),
  ];
  const sources = detection(
    { antigravity: "unavailable", codex: "error", pi: "error", claude: "ready" },
    Object.fromEntries(entries.map((entry) => [entry.provider, entry.status])),
  );
  expect(
    providersNeedingAttention({ entries, serverId: "dev", definitions, sources }).map(
      (entry) => entry.provider,
    ),
  ).toEqual(["pi", "claude"]);
  // A standalone daemon has no shared catalog and keeps reporting every enabled failure.
  expect(
    providersNeedingAttention({ entries, serverId: "dev", definitions: undefined, sources: [] })
      .length,
  ).toBe(4);
});

test("provider names use the manifest, then the plugin label, then a readable ID", () => {
  function name(id: string, providerType: string, label?: string) {
    return groupInstallationProviders([
      { id, providerType, policy: { label }, bindings: { host: providerType } },
    ])[0].name;
  }
  expect(name("plugin/antigravity/antigravity", "antigravity", "Antigravity")).toBe("Antigravity");
  expect(name("plugin/muse/muse", "muse", "Muse Code")).toBe("Muse Code");
  // An account's label names one connection, never the provider.
  expect(name("claude-account-1", "claude", "Claude 1")).toBe("Claude");
  expect(name("codex", "codex")).toBe("Codex");
  expect(name("custom-provider", "custom-provider")).toBe("Custom Provider");
});

test("plugin family names do not depend on account order", () => {
  const account: InstallationProvider = {
    id: "account/first",
    providerType: "custom-provider",
    bindings: {},
    policy: { label: "Personal account" },
  };
  const plugin: InstallationProvider = {
    id: "plugin/custom-provider",
    providerType: "custom-provider",
    bindings: {},
    policy: { label: "Custom CLI" },
  };
  for (const definitions of [
    [account, plugin],
    [plugin, account],
  ]) {
    expect(groupInstallationProviders(definitions)[0].name).toBe("Custom CLI");
  }
});

test("reconnect walks expired connections on Host and leaves first connections to their row", () => {
  const families = groupInstallationProviders(
    [
      {
        id: "account/work",
        providerType: "codex",
        accountId: "work",
        bindings: { host: "codex-work", dev: "codex-work" },
        policy: { label: "Work", enabled: true },
      },
      {
        id: "account/home",
        providerType: "codex",
        accountId: "home",
        bindings: { host: "codex-home" },
        policy: { label: "Home", enabled: true },
      },
      {
        id: "claude/default",
        providerType: "claude",
        bindings: { host: "claude" },
        policy: { enabled: true },
      },
    ],
    "active",
    [{ serverId: "host", kind: "host", entries: [{ provider: "codex-work", status: "ready" }] }],
  );
  const sources: SignInSource[] = [
    {
      serverId: "dev",
      kind: "container",
      providers: { "codex-work": { extends: "codex" } } as SignInSource["providers"],
      entries: [],
      usage: [],
    },
    {
      serverId: "host",
      kind: "host",
      providers: {
        "codex-work": { extends: "codex" },
        "codex-home": { extends: "codex" },
        claude: {},
      } as SignInSource["providers"],
      entries: [{ provider: "claude", status: "error", enabled: true }],
      usage: [
        {
          providerId: "codex-work",
          authRecovery: { method: "device_code", instructions: "" },
        },
        { providerId: "codex-home", status: "available" },
      ] as unknown as SignInSource["usage"],
    },
  ];
  // Sign-in runs on Host even when Dev is listed first.
  expect(connectionsNeedingSignIn(families, sources)).toMatchObject([
    { accountId: "account/work", serverId: "host", action: "Reconnect", name: "Work" },
    { accountId: "default/claude", action: "Connect" },
  ]);
  const claude = families.find((family) => family.id === "claude")!;
  claude.installed = true;
  expect(awaitingFirstConnection(claude, sources)).toMatchObject({ action: "Connect" });
  // Without a snapshot yet, a Claude connection is not called signed out.
  expect(awaitingFirstConnection(claude, [{ ...sources[1]!, entries: undefined }])).toBeNull();
});

test("signed-in accounts with inaccessible Host credentials need attention but skip reconnect", () => {
  const ids = ["first", "second"];
  const definitions = ids.map((id) => ({
    id,
    accountId: id,
    providerType: "claude",
    bindings: { host: id },
    policy: { enabled: true, label: id },
  }));
  const entries = ids.map((provider) => ({
    provider,
    enabled: true,
    status: "error" as const,
    hostCredentialUnavailable: true as const,
    hostGrantExpiresAt: Date.now() + 60_000,
  }));
  const families = groupInstallationProviders(definitions);
  const host: SignInSource = {
    serverId: "host",
    kind: "host",
    providers: { first: { extends: "claude" }, second: { extends: "claude" } },
    entries,
    usage: [],
  };
  expect(connectionsNeedingSignIn(families, [host])).toEqual([]);
  expect(
    providersNeedingAttention({ entries, serverId: "host", definitions, sources: [] }),
  ).toEqual(entries);
});

test("auto-detected Host sign-ins use '<Provider> on Host', preserve custom names, and leave quietly on sign-out", () => {
  const claudeDefault = builtin("claude");
  const codexDefault = builtin("codex");
  const renamedDefault = builtin("antigravity", { label: "Redwood" });
  const manual: InstallationProvider = {
    id: "account/shop",
    providerType: "claude",
    accountId: "shop",
    bindings: { host: "claude-shop" },
    policy: { label: "Shop", enabled: true },
  };
  const explicitOff = builtin("codex", { enabled: false });

  // Signed-in Host defaults appear in the unified list as "<Provider> on Host".
  const signedIn = groupInstallationProviders(
    [claudeDefault, manual, codexDefault, renamedDefault],
    "active",
    [
      {
        serverId: "host",
        kind: "host",
        entries: [
          { provider: "claude", status: "ready" },
          { provider: "claude-shop", status: "ready" },
          { provider: "codex", status: "ready" },
          { provider: "antigravity", status: "ready" },
        ],
      },
    ],
  );
  expect(signedIn.find((family) => family.id === "claude")!.accounts.map((a) => a.name)).toEqual([
    "Claude on Host",
    "Shop",
  ]);
  expect(signedIn.find((family) => family.id === "codex")!.accounts.map((a) => a.name)).toEqual([
    "Codex on Host",
  ]);
  expect(
    signedIn.find((family) => family.id === "antigravity")!.accounts.map((a) => a.name),
  ).toEqual(["Redwood"]);

  // When an untouched Host default signs out, it leaves the list quietly (with or without added accounts).
  const signedOut = groupInstallationProviders([claudeDefault, manual, codexDefault], "active", [
    {
      serverId: "host",
      kind: "host",
      entries: [
        { provider: "claude", status: "unavailable", detected: "signed-out" },
        { provider: "claude-shop", status: "ready" },
        { provider: "codex", status: "unavailable", detected: "signed-out" },
      ],
    },
  ]);
  const claude = signedOut.find((family) => family.id === "claude")!;
  expect(claude.installed).toBe(true);
  expect(claude.enabled).toBe(true);
  expect(claude.accounts.map((a) => a.name)).toEqual(["Shop"]);

  const codex = signedOut.find((family) => family.id === "codex")!;
  expect(codex.installed).toBe(true);
  expect(codex.enabled).toBe(false);
  expect(codex.accounts).toEqual([]);

  // An explicit Off switch stays visible so the owner's toggle remains reversible.
  const toggledOff = groupInstallationProviders([explicitOff], "active", [
    {
      serverId: "host",
      kind: "host",
      entries: [{ provider: "codex", status: "unavailable", detected: "signed-out" }],
    },
  ]);
  expect(toggledOff[0]!.accounts.map((a) => [a.name, a.enabled])).toEqual([
    ["Codex on Host", false],
  ]);

  // Legacy "Default connection" labels also normalize to "<Provider> on Host".
  expect(
    connectionLabel(
      { name: "Claude" },
      { id: "default/claude", name: "Default connection", enabled: true, definitions: [] },
    ),
  ).toBe("Claude on Host");
});
