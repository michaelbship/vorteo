import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import type { ProviderUsage } from "./types";
import { AddClaudeAccountButton, AddProviderAccountButton } from "./add-account";

const HOST_ONLY_ENVIRONMENTS: Array<{
  kind: "host" | "container";
  serverId: string;
  endpoint: string;
  useTls: boolean;
}> = [{ kind: "host", serverId: "host", endpoint: "h.example.test", useTls: true }];
const MULTI_ENVIRONMENTS: Array<{
  kind: "host" | "container";
  serverId: string;
  endpoint: string;
  useTls: boolean;
}> = [
  { kind: "host", serverId: "host", endpoint: "h.example.test", useTls: true },
  { kind: "container", serverId: "dev", endpoint: "d.example.test", useTls: true },
];

const state = vi.hoisted(() => ({
  definitions: [] as InstallationProvider[],
  usage: [] as unknown[],
  entries: [] as unknown[],
  client: null as unknown,
  feature: true,
  featureByServer: {} as Record<string, boolean>,
  environments: [
    { kind: "host", serverId: "host", endpoint: "h.example.test", useTls: true },
    { kind: "container", serverId: "dev", endpoint: "d.example.test", useTls: true },
  ] as Array<{ kind: "host" | "container"; serverId: string; endpoint: string; useTls: boolean }>,
  loginPanelProps: null as Record<string, unknown> | null,
  savedUpdates: [] as unknown[],
}));

vi.mock("@/components/adaptive-modal-sheet", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  AdaptiveModalSheet: ({
    header,
    children,
    footer,
  }: {
    header: { title: string };
    children: ReactNode;
    footer: ReactNode;
  }) => (
    <div data-testid="sheet">
      <h2>{header.title}</h2>
      {children}
      {footer}
    </div>
  ),
}));
vi.mock("@/execution-installation/panel", () => ({ PasswordFileHint: () => null }));
vi.mock("./login-panel", () => ({
  ProviderLoginPanel: (props: Record<string, unknown>) => {
    state.loginPanelProps = props;
    return <div data-testid="mock-provider-login-panel" />;
  },
}));
vi.mock("@/execution-installation/owner-access", () => ({
  useOwnerAccess: () => ({
    status: "unlocked",
    busy: false,
    error: null,
    unlock: vi.fn(),
    lock: vi.fn(),
  }),
}));
vi.mock("@/execution-installation/policy", () => ({
  findInstallationEnvironment: (_installation: unknown, serverId: string) =>
    state.environments.find((environment) => environment.serverId === serverId) ?? null,
  readExecutionInstallation: () => ({
    installationId: "installation",
    environments: state.environments,
  }),
  installationHasDev: () =>
    state.environments.some((environment) => environment.kind === "container"),
}));
vi.mock("@/execution-installation/settings", () => ({
  requestInstallationSettings: vi.fn(
    async (update?: { settings?: { providerDefinitions?: InstallationProvider[] } }) => {
      if (update?.settings?.providerDefinitions) {
        state.savedUpdates.push(update);
        state.definitions = update.settings.providerDefinitions;
      }
      return {
        version: 1,
        revision: 1,
        sources: {},
        settings: {
          providerDefinitions: state.definitions,
          resourceExclusions: {},
        },
      };
    },
  ),
  useInstallationSettings: () => ({
    data: {
      revision: 1,
      settings: { providerDefinitions: state.definitions, resourceExclusions: {} },
    },
  }),
}));
vi.mock("./use-provider-usage", () => ({
  providerUsageQueryKey: (serverId: string) => ["providerUsage", serverId],
  useProviderUsage: () => ({
    view: { kind: "ready", payload: { providers: state.usage }, isRefreshing: false },
    canFetch: true,
    refresh: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  refreshAndApplyProvidersSnapshot: vi.fn(),
  useProvidersSnapshot: () => ({ entries: state.entries }),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: { providers: {} } }),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => state.feature,
  useHostFeatureMap: (serverIds: string[]) =>
    new Map(serverIds.map((id) => [id, state.featureByServer[id] ?? state.feature])),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => state.client,
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (value: unknown) => unknown) =>
    select({ sessions: { host: { serverInfo: { permissions: ["daemon.manage"] } } } }),
}));
vi.mock("./use-provider-login", () => ({ useSharedInstallationSignIn: () => true }));

let root: Root | undefined;
let container: HTMLDivElement | undefined;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("React", React);
  await page.viewport(1280, 800);
  state.definitions = [];
  state.usage = [];
  state.entries = [];
  state.client = null;
  state.feature = true;
  state.featureByServer = {};
  state.environments = [...MULTI_ENVIRONMENTS];
  state.loginPanelProps = null;
  state.savedUpdates = [];
});
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
});

const claudeDefault: InstallationProvider = {
  id: "claude",
  providerType: "claude",
  bindings: { host: "claude", dev: "claude" },
  policy: {},
};
const claudeUsage: ProviderUsage = {
  providerId: "claude",
  displayName: "Claude",
  status: "available",
  planLabel: "Max 20x",
  windows: [],
};

async function openSheet() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient();
  act(() =>
    root!.render(
      <QueryClientProvider client={client}>
        <AddClaudeAccountButton serverId="host" />
      </QueryClientProvider>,
    ),
  );
  await act(async () => {
    document.querySelector<HTMLElement>('[data-testid="add-claude-account"]')!.click();
  });
  return document.querySelector<HTMLElement>('[data-testid="sheet"]')!;
}

test("names the signed-in default connection before adding a second account", async () => {
  state.definitions = [claudeDefault];
  state.usage = [claudeUsage];
  const sheet = await openSheet();
  const notice = sheet.querySelector<HTMLElement>('[data-testid="claude-existing-connection"]')!;
  expect(notice.textContent).toContain("Claude is already connected: Host CLI sign-in (Max 20x).");
  expect(notice.textContent).toContain("second, separate Claude account");
  expect(sheet.querySelector("h2")!.textContent).toBe("Add another Claude account");
  expect(
    sheet.querySelector<HTMLElement>('[data-testid="claude-account-create"]')!.textContent,
  ).toBe("Create additional account");
});

test("a detected CLI and an added account both count as existing", async () => {
  state.definitions = [
    claudeDefault,
    {
      id: "claude-1",
      providerType: "claude",
      accountSetup: { provider: "claude", creationId: "11111111-1111-4111-8111-111111111111" },
      bindings: { host: "claude-account-1", dev: "claude-account-1" },
      policy: { label: "Claude 1" },
    },
  ];
  state.entries = [{ provider: "claude", status: "ready" }];
  const sheet = await openSheet();
  expect(
    sheet.querySelector<HTMLElement>('[data-testid="claude-existing-connection"]')!.textContent,
  ).toContain("Claude is already connected: Host CLI, sign-in not confirmed, Claude 1.");
});

test("with nothing connected the sheet adds the first account without a notice", async () => {
  state.definitions = [claudeDefault];
  const sheet = await openSheet();
  expect(sheet.querySelector('[data-testid="claude-existing-connection"]')).toBeNull();
  expect(sheet.querySelector("h2")!.textContent).toBe("Add Claude account");
  expect(
    sheet.querySelector<HTMLElement>('[data-testid="claude-account-create"]')!.textContent,
  ).toBe("Create account");
});

const antigravityAccounts = {
  loginMode: "oauth-code" as const,
  signInButtonLabel: "Open Antigravity sign-in",
  codeInputPrompt: "Paste the authorization code or callback URL from Google",
  fields: [
    {
      key: "endpoint",
      label: "Custom endpoint",
      kind: "url" as const,
      defaultValue: "https://agy.example.test",
    },
  ],
};
const oauthCodeAccounts = { loginMode: "oauth-code" as const };
const noLoginAccounts = { loginMode: "none" as const };

test("AddProviderAccountButton creates a generic Antigravity account on a Host-only installation and hands off to login panel", async () => {
  state.environments = [...HOST_ONLY_ENVIRONMENTS];
  const createProviderAccount = vi.fn(async (_base: string, _creationId: string, name: string) => ({
    providerId: "antigravity-account-1111",
    name,
  }));
  state.client = { createProviderAccount };
  const onCreated = vi.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const queryClient = new QueryClient();

  act(() =>
    root!.render(
      <QueryClientProvider client={queryClient}>
        <AddProviderAccountButton
          serverId="host"
          baseProviderId="antigravity"
          providerLabel="Antigravity"
          accounts={antigravityAccounts}
          onCreated={onCreated}
        />
      </QueryClientProvider>,
    ),
  );

  await act(async () => {
    document.querySelector<HTMLElement>('[data-testid="add-antigravity-account"]')!.click();
  });

  await expect
    .poll(() => document.querySelector('[data-testid="antigravity-account-create"]'))
    .not.toBeNull();
  const sheet = document.querySelector<HTMLElement>('[data-testid="sheet"]')!;
  expect(sheet.querySelector("h2")!.textContent).toBe("Add Antigravity account");
  expect(sheet.querySelector('[data-testid="antigravity-per-environment-signin-hint"]')).toBeNull();
  expect(sheet.querySelector('[data-testid="antigravity-account-field-endpoint"]')).not.toBeNull();

  await act(async () => {
    sheet.querySelector<HTMLElement>('[data-testid="antigravity-account-create"]')!.click();
  });

  expect(createProviderAccount).toHaveBeenCalledWith(
    "antigravity",
    expect.any(String),
    "Antigravity 1",
    { endpoint: "https://agy.example.test" },
  );
  expect(state.savedUpdates).toHaveLength(1);
  expect(onCreated).toHaveBeenCalledWith({
    providerId: "antigravity-account-1111",
    name: "Antigravity 1",
  });
  expect(state.loginPanelProps).toMatchObject({
    serverId: "host",
    providerId: "antigravity-account-1111",
    provider: "antigravity",
    providerLabel: "Antigravity",
    accounts: antigravityAccounts,
  });
});

test("AddProviderAccountButton gates on genericAccountCreation capability on the Home Host", async () => {
  state.environments = [...HOST_ONLY_ENVIRONMENTS];
  state.feature = false;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const queryClient = new QueryClient();
  act(() =>
    root!.render(
      <QueryClientProvider client={queryClient}>
        <AddProviderAccountButton
          serverId="host"
          baseProviderId="antigravity"
          providerLabel="Antigravity"
          accounts={oauthCodeAccounts}
        />
      </QueryClientProvider>,
    ),
  );
  await act(async () => {
    document.querySelector<HTMLElement>('[data-testid="add-antigravity-account"]')!.click();
  });
  const sheet = document.querySelector<HTMLElement>('[data-testid="sheet"]')!;
  expect(sheet.querySelector('[data-testid="antigravity-account-create"]')).toBeNull();
  expect(sheet.textContent).toContain("Update this host to add accounts here.");
});

test("AddProviderAccountButton binds non-interactive generic accounts to Host only and ignores outdated Dev capabilities", async () => {
  state.environments = [...MULTI_ENVIRONMENTS];
  state.featureByServer = { host: true, dev: false };
  const createProviderAccount = vi.fn(async (_base: string, _creationId: string, name: string) => ({
    providerId: "custom-account-1",
    name,
  }));
  state.client = { createProviderAccount };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const queryClient = new QueryClient();
  act(() =>
    root!.render(
      <QueryClientProvider client={queryClient}>
        <AddProviderAccountButton
          serverId="host"
          baseProviderId="custom"
          providerLabel="Custom"
          accounts={noLoginAccounts}
        />
      </QueryClientProvider>,
    ),
  );
  await act(async () => {
    document.querySelector<HTMLElement>('[data-testid="add-custom-account"]')!.click();
  });
  await act(async () => {
    document.querySelector<HTMLElement>('[data-testid="custom-account-create"]')!.click();
  });
  expect(document.querySelector('[data-testid="mock-provider-login-panel"]')).toBeNull();
  expect(
    document.querySelector<HTMLElement>('[data-testid="custom-account-created"]')!.textContent,
  ).toBe("Custom 1 added.");
  const saved = state.savedUpdates[0] as {
    settings: { providerDefinitions: InstallationProvider[] };
  };
  expect(saved.settings.providerDefinitions).toHaveLength(1);
  expect(Object.keys(saved.settings.providerDefinitions[0]!.bindings)).toEqual(["host"]);
});

test("AddProviderAccountButton shows migration guidance first for interactive OAuth providers on a legacy multi-environment installation even when Dev lacks genericAccountCreation", async () => {
  state.environments = [...MULTI_ENVIRONMENTS];
  state.featureByServer = { host: true, dev: false };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const queryClient = new QueryClient();
  act(() =>
    root!.render(
      <QueryClientProvider client={queryClient}>
        <AddProviderAccountButton
          serverId="host"
          baseProviderId="antigravity"
          providerLabel="Antigravity"
          accounts={oauthCodeAccounts}
        />
      </QueryClientProvider>,
    ),
  );
  await act(async () => {
    document.querySelector<HTMLElement>('[data-testid="add-antigravity-account"]')!.click();
  });
  expect(document.querySelector('[data-testid="sheet"]')?.textContent).toContain(
    "Additional accounts for this provider are only available after migrating off the legacy Dev container in Settings > System > Workers.",
  );
  expect(document.querySelector('[data-testid="sheet"]')?.textContent).not.toContain(
    "Update every installation environment",
  );
  expect(document.querySelector('[data-testid="antigravity-account-create"]')).toBeNull();
});
