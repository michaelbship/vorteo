import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProviderAccountSupport } from "@getpaseo/plugin/server/provider";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import {
  planProviderRemoval,
  deleteManagedProviderCredentials,
  signOutGenericAccount,
} from "./removal.js";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});
function fixture() {
  const paseoHome = mkdtempSync(path.join(tmpdir(), "provider-removal-"));
  homes.push(paseoHome);
  const providerId = "codex-account-11111111-1111-4111-8111-111111111111";
  const home = path.join(paseoHome, "codex-accounts", providerId);
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, "auth.json"), "test credential", { mode: 0o600 });
  const providers = MutableDaemonConfigSchema.parse({
    mcp: { injectIntoAgents: false },
    providers: { [providerId]: { extends: "codex", label: "Work", env: { CODEX_HOME: home } } },
  }).providers;
  return {
    paseoHome,
    providerId,
    home,
    providers,
    defaultCodexHome: path.join(paseoHome, "external"),
    defaultClaudeHome: path.join(paseoHome, "external-claude"),
  };
}

it("deletes an exclusively managed account including credentials without touching external files", () => {
  const f = fixture();
  mkdirSync(f.defaultCodexHome);
  const externalAuth = path.join(f.defaultCodexHome, "auth.json");
  writeFileSync(externalAuth, "external credential");
  symlinkSync(f.defaultCodexHome, path.join(f.home, "external-link"));
  const plan = planProviderRemoval(f);
  expect(plan.credentials).toBe("managed");
  deleteManagedProviderCredentials(f, plan.revision);
  expect(existsSync(f.home)).toBe(false);
  expect(existsSync(externalAuth)).toBe(true);
});

it("retains shared credentials even when the other connection is disabled or uses a symlink", () => {
  const f = fixture();
  const alias = path.join(f.paseoHome, "alias");
  symlinkSync(f.home, alias);
  f.providers.other = {
    extends: "codex",
    label: "Other account",
    enabled: false,
    env: { CODEX_HOME: alias },
  };
  const plan = planProviderRemoval(f);
  expect(plan.credentials).toBe("shared");
  expect(plan.sharedWith).toEqual(["Other account"]);
  deleteManagedProviderCredentials(f, plan.revision);
  expect(existsSync(path.join(f.home, "auth.json"))).toBe(true);
});

it("retains external CLI credentials and rejects changed confirmation revisions", () => {
  const f = fixture();
  const plan = planProviderRemoval(f);
  f.providers[f.providerId].env = { CODEX_HOME: f.defaultCodexHome };
  expect(() => deleteManagedProviderCredentials(f, plan.revision)).toThrow("changed");
  expect(planProviderRemoval(f).credentials).toBe("shared");
  f.providers[f.providerId].env = { CODEX_HOME: path.join(f.paseoHome, "another-cli") };
  expect(planProviderRemoval(f).credentials).toBe("external");
  expect(existsSync(path.join(f.home, "auth.json"))).toBe(true);
});

it("does not treat symlink escapes or arbitrary directory names as managed accounts", () => {
  const f = fixture();
  rmSync(f.home, { recursive: true });
  mkdirSync(f.defaultCodexHome);
  symlinkSync(f.defaultCodexHome, f.home);
  expect(planProviderRemoval(f).credentials).toBe("shared");
  f.providers[f.providerId].env = {
    CODEX_HOME: path.join(f.paseoHome, "codex-accounts", "unowned"),
  };
  expect(planProviderRemoval(f).credentials).toBe("external");
});

it("handles accounts that have never signed in and refuses built-in deletion", () => {
  const f = fixture();
  rmSync(f.home, { recursive: true });
  const plan = planProviderRemoval(f);
  expect(() => deleteManagedProviderCredentials(f, plan.revision)).not.toThrow();
  f.providers.codex = { enabled: true };
  expect(() => planProviderRemoval({ ...f, providerId: "codex" })).toThrow("Built-in");
});

it("rejects legacy config removal that would orphan managed credentials, including shared batches", async () => {
  const { DaemonConfigStore } = await import("../../server/daemon-config-store.js");
  const f = fixture();
  const store = new DaemonConfigStore(
    f.paseoHome,
    MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false }, providers: f.providers }),
  );
  expect(() => store.patch({ removeProviders: [f.providerId] })).toThrow("connection deletion");
  store.patch({
    providers: { alias: { extends: "codex", label: "Alias", env: { CODEX_HOME: f.home } } },
  });
  expect(() => store.patch({ removeProviders: [f.providerId, "alias"] })).toThrow(
    "connection deletion",
  );
  store.patch({ removeProviders: [f.providerId] });
  expect(existsSync(path.join(f.home, "auth.json"))).toBe(true);
  const input = { ...f, providerId: "alias", providers: store.get().providers };
  const plan = planProviderRemoval(input);
  deleteManagedProviderCredentials(input, plan.revision);
  store.patch({ removeProviders: ["alias"] });
  expect(existsSync(f.home)).toBe(false);
});

it("refuses a managed-directory symlink instead of claiming its target credentials were deleted", () => {
  const f = fixture();
  const target = path.join(
    f.paseoHome,
    "codex-accounts",
    "codex-account-22222222-2222-4222-8222-222222222222",
  );
  mkdirSync(target);
  writeFileSync(path.join(target, "auth.json"), "test credential");
  rmSync(f.home, { recursive: true });
  symlinkSync(target, f.home);
  const plan = planProviderRemoval(f);
  expect(plan.credentials).toBe("managed");
  expect(() => deleteManagedProviderCredentials(f, plan.revision)).toThrow("symbolic link");
  expect(existsSync(path.join(target, "auth.json"))).toBe(true);
});

it("removes only exclusively managed Claude files and preserves aliases and external CLI homes", () => {
  const f = fixture();
  const providerId = f.providerId.replace("codex", "claude");
  const home = path.join(f.paseoHome, "claude-accounts", providerId);
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, ".credentials.json"), "test credential");
  const input = {
    ...f,
    providerId,
    defaultClaudeHome: path.join(f.paseoHome, "external-claude"),
    providers: MutableDaemonConfigSchema.parse({
      mcp: { injectIntoAgents: false },
      providers: {
        [providerId]: { extends: "claude", env: { CLAUDE_CONFIG_DIR: home } },
        alias: { extends: "claude", enabled: false, env: { CLAUDE_CONFIG_DIR: home } },
      },
    }).providers,
  };
  const shared = planProviderRemoval(input);
  expect(shared.credentials).toBe("shared");
  deleteManagedProviderCredentials(input, shared.revision);
  expect(existsSync(home)).toBe(true);
  delete input.providers.alias;
  const exclusive = planProviderRemoval(input);
  expect(exclusive.credentials).toBe("managed");
  expect(() => deleteManagedProviderCredentials(input, shared.revision)).toThrow("changed");
  deleteManagedProviderCredentials(input, exclusive.revision);
  expect(existsSync(home)).toBe(false);
  expect(existsSync(f.home)).toBe(true);
  input.providers[providerId].env = { CLAUDE_CONFIG_DIR: input.defaultClaudeHome };
  expect(planProviderRemoval(input).credentials).toBe("shared");
});

it("requires managed deletion before a legacy config patch can remove a Claude account", async () => {
  const { DaemonConfigStore } = await import("../../server/daemon-config-store.js");
  const { createClaudeAccount } = await import("./create-account.js");
  const f = fixture();
  const store = new DaemonConfigStore(
    f.paseoHome,
    MutableDaemonConfigSchema.parse({
      mcp: { injectIntoAgents: false },
      providers: {},
    }),
  );
  const { providerId } = await createClaudeAccount({
    paseoHome: f.paseoHome,
    store,
    name: "Work",
    creationId: "33333333-3333-4333-8333-333333333333",
  });
  const home = path.join(f.paseoHome, "claude-accounts", providerId);
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, ".credentials.json"), "test credential");
  expect(() => store.patch({ removeProviders: [providerId] })).toThrow("connection deletion");
  const input = { ...f, providerId, providers: store.get().providers };
  deleteManagedProviderCredentials(input, planProviderRemoval(input).revision);
  expect(() => store.patch({ removeProviders: [providerId] })).not.toThrow();
});

for (const providerId of ["antigravity", "muse"]) {
  it(`allows deleting ${providerId} without touching CLI credentials`, () => {
    const f = fixture();
    f.providers[providerId] = { enabled: false };
    const input = { ...f, providerId };
    const plan = planProviderRemoval(input);
    expect(plan.credentials).toBe("external");
    expect(deleteManagedProviderCredentials(input, plan.revision)).toEqual(plan);
    expect(existsSync(path.join(f.home, "auth.json"))).toBe(true);
  });
}

it("retains deletion confirmation across policy projection but rejects account identity changes", () => {
  const f = fixture();
  const plan = planProviderRemoval(f);
  f.providers[f.providerId].enabled = false;
  f.providers[f.providerId].models = [{ id: "new-model", label: "New model" }];
  f.providers.unrelated = {
    extends: "codex",
    label: "Unrelated",
    env: { CODEX_HOME: path.join(f.paseoHome, "unrelated") },
  };
  expect(planProviderRemoval(f).revision).toBe(plan.revision);
  f.providers[f.providerId].installationAccountId = "799c2e5f-63c0-4776-90f6-d094a4b718c5";
  expect(() => deleteManagedProviderCredentials(f, plan.revision)).toThrow("changed");
  expect(existsSync(path.join(f.home, "auth.json"))).toBe(true);
  delete f.providers[f.providerId].installationAccountId;
  f.providers[f.providerId].env!.EXTRA_TOKEN = "changed credential";
  expect(() => deleteManagedProviderCredentials(f, plan.revision)).toThrow("changed");
  expect(existsSync(path.join(f.home, "auth.json"))).toBe(true);
  delete f.providers[f.providerId].env!.EXTRA_TOKEN;
  f.providers[f.providerId].label = "Different account name";
  expect(() => deleteManagedProviderCredentials(f, plan.revision)).toThrow("changed");
  expect(existsSync(path.join(f.home, "auth.json"))).toBe(true);
});

it("plans and deletes exclusively managed generic accounts while guarding symlinks and shared dirs", () => {
  const f = fixture();
  const providerId = "copilot-account-44444444-4444-4444-8444-444444444444";
  const home = path.join(f.paseoHome, "copilot-accounts", providerId);
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, "hosts.json"), "token", { mode: 0o600 });
  const input = {
    ...f,
    providerId,
    providers: {
      [providerId]: {
        extends: "copilot",
        label: "Copilot Work",
        env: { COPILOT_HOME: home },
      },
    },
  };

  // Shared via symlink alias retains credentials.
  const alias = path.join(f.paseoHome, "copilot-alias");
  symlinkSync(home, alias);
  input.providers.alias = {
    extends: "copilot",
    label: "Copilot Alias",
    env: { COPILOT_HOME: alias },
  };
  const sharedPlan = planProviderRemoval(input);
  expect(sharedPlan.credentials).toBe("shared");
  expect(sharedPlan.sharedWith).toEqual(["Copilot Alias"]);
  deleteManagedProviderCredentials(input, sharedPlan.revision);
  expect(existsSync(path.join(home, "hosts.json"))).toBe(true);

  // Exclusive managed directory is deleted cleanly.
  delete input.providers.alias;
  const managedPlan = planProviderRemoval(input);
  expect(managedPlan.credentials).toBe("managed");
  deleteManagedProviderCredentials(input, managedPlan.revision);
  expect(existsSync(home)).toBe(false);

  // Symlink inside managed root pointing to another managed directory is refused.
  const target = path.join(
    f.paseoHome,
    "copilot-accounts",
    "copilot-account-55555555-5555-4555-8555-555555555555",
  );
  mkdirSync(target, { recursive: true });
  writeFileSync(path.join(target, "hosts.json"), "target-token");
  symlinkSync(target, home);
  const symlinkPlan = planProviderRemoval(input);
  expect(symlinkPlan.credentials).toBe("external");
  deleteManagedProviderCredentials(input, symlinkPlan.revision);
  expect(existsSync(path.join(target, "hosts.json"))).toBe(true);

  // Symlink escape outside managed root is treated as external.
  rmSync(home);
  const externalDir = path.join(f.paseoHome, "external-copilot");
  mkdirSync(externalDir, { recursive: true });
  symlinkSync(externalDir, home);
  expect(planProviderRemoval(input).credentials).toBe("external");
});

it("requires managed deletion before legacy config removal for a generic account", async () => {
  const { DaemonConfigStore } = await import("../../server/daemon-config-store.js");
  const f = fixture();
  const providerId = "copilot-account-66666666-6666-4666-8666-666666666666";
  const home = path.join(f.paseoHome, "copilot-accounts", providerId);
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, "hosts.json"), "token");
  const store = new DaemonConfigStore(
    f.paseoHome,
    MutableDaemonConfigSchema.parse({
      mcp: { injectIntoAgents: false },
      providers: {
        [providerId]: {
          extends: "copilot",
          label: "Copilot",
          env: { COPILOT_HOME: home },
        },
      },
    }),
  );
  expect(() => store.patch({ removeProviders: [providerId] })).toThrow("connection deletion");
  const input = { ...f, providerId, providers: store.get().providers };
  deleteManagedProviderCredentials(input, planProviderRemoval(input).revision);
  expect(() => store.patch({ removeProviders: [providerId] })).not.toThrow();
});

it("runs signOutGenericAccount with non-blocking warnings on errors, warnings, and timeout", async () => {
  await expect(signOutGenericAccount({ accountDir: "/tmp/none" })).resolves.toBeUndefined();

  const okSupport: ProviderAccountSupport = {
    loginMode: "device-code",
    buildEnv: ({ accountDir }) => ({ HOME_DIR: accountDir }),
    signOut: async () => ({}),
  };
  await expect(
    signOutGenericAccount({ accountSupport: okSupport, accountDir: "/tmp/ok" }),
  ).resolves.toBeUndefined();

  const warnSupport: ProviderAccountSupport = {
    ...okSupport,
    signOut: async () => ({ warning: "Could not revoke remote session." }),
  };
  await expect(
    signOutGenericAccount({ accountSupport: warnSupport, accountDir: "/tmp/warn" }),
  ).resolves.toBe("Could not revoke remote session.");

  const errorSupport: ProviderAccountSupport = {
    ...okSupport,
    signOut: async () => {
      throw new Error("keychain locked");
    },
  };
  await expect(
    signOutGenericAccount({ accountSupport: errorSupport, accountDir: "/tmp/err" }),
  ).resolves.toContain("keychain locked");

  vi.useFakeTimers();
  try {
    const hangingSupport: ProviderAccountSupport = {
      ...okSupport,
      signOut: () => new Promise(() => {}),
    };
    const pending = signOutGenericAccount({
      accountSupport: hangingSupport,
      accountDir: "/tmp/hang",
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(pending).resolves.toContain("timed out");
  } finally {
    vi.useRealTimers();
  }
});

it("skips plugin sign-out when an Antigravity home holds a pre-cut projected credential, but runs sign-out on a normal Host home", async () => {
  const signOut = vi.fn(async () => ({}));
  const support: ProviderAccountSupport = {
    loginMode: "oauth-code",
    buildEnv: ({ accountDir }) => ({ HOME: accountDir }),
    signOut,
  };

  // Marker 1: .vorteo-signin/projection.json written by the pre-cut staging build.
  const projectedByJournal = mkdtempSync(path.join(tmpdir(), "agy-projected-journal-"));
  homes.push(projectedByJournal);
  mkdirSync(path.join(projectedByJournal, ".vorteo-signin"), { recursive: true });
  writeFileSync(path.join(projectedByJournal, ".vorteo-signin", "projection.json"), "{}");
  await expect(
    signOutGenericAccount({ accountSupport: support, accountDir: projectedByJournal }),
  ).resolves.toBeUndefined();
  expect(signOut).not.toHaveBeenCalled();

  // Marker 2: access-only antigravity-oauth-token without a refresh_token.
  const projectedByToken = mkdtempSync(path.join(tmpdir(), "agy-projected-token-"));
  homes.push(projectedByToken);
  mkdirSync(path.join(projectedByToken, ".gemini", "antigravity-cli"), { recursive: true });
  writeFileSync(
    path.join(projectedByToken, ".gemini", "antigravity-cli", "antigravity-oauth-token"),
    JSON.stringify({ token: { access_token: "access-only" } }),
  );
  await expect(
    signOutGenericAccount({ accountSupport: support, accountDir: projectedByToken }),
  ).resolves.toBeUndefined();
  expect(signOut).not.toHaveBeenCalled();

  // Normal Home Host home with a refresh_token still invokes sign-out.
  const hostHome = mkdtempSync(path.join(tmpdir(), "agy-host-home-"));
  homes.push(hostHome);
  mkdirSync(path.join(hostHome, ".gemini", "antigravity-cli"), { recursive: true });
  writeFileSync(
    path.join(hostHome, ".gemini", "antigravity-cli", "antigravity-oauth-token"),
    JSON.stringify({ token: { access_token: "access", refresh_token: "refresh" } }),
  );
  await expect(
    signOutGenericAccount({ accountSupport: support, accountDir: hostHome }),
  ).resolves.toBeUndefined();
  expect(signOut).toHaveBeenCalledOnce();
});
