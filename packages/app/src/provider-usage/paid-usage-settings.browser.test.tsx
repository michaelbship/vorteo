/* oxlint-disable react-perf/jsx-no-new-object-as-prop, react-perf/jsx-no-new-function-as-prop -- The walkthrough fixture lays out its page and mocks inline; nothing here is a rendered product path. */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import type {
  InstallationSettings,
  InstallationSettingsUpdate,
} from "@getpaseo/protocol/installation-settings";
import { SharedProvidersPage } from "@/screens/settings/shared-providers-page";
import { i18n } from "@/i18n/i18next";
import type { ProviderUsage } from "@getpaseo/protocol/messages";

// "When a plan runs out" on the real Settings › Accounts page: Keep going, Wait and Per account.
// The coordinator and the host's usage readings are fakes over synthetic accounts (no real
// account is read or used); module mocks are whole replacements, never partial.

vi.mock("expo-router", () => ({
  router: { push: vi.fn(), replace: vi.fn(), navigate: vi.fn(), back: vi.fn() },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), navigate: vi.fn(), back: vi.fn() }),
  usePathname: () => "/settings/accounts",
  useLocalSearchParams: () => ({}),
  useGlobalSearchParams: () => ({}),
  useRootNavigationState: () => undefined,
  useFocusEffect: () => undefined,
  useNavigationContainerRef: () => null,
  Redirect: () => null,
  Stack: () => null,
  ExpoRoot: () => null,
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn(async () => true) }));
// The browser theme stub gives the animated Switch no colours; a plain checkbox stands in.
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    accessibilityLabel,
  }: {
    value: boolean;
    onValueChange?: (value: boolean) => void;
    accessibilityLabel?: string;
  }) => (
    <input
      type="checkbox"
      checked={value}
      aria-label={accessibilityLabel}
      onChange={(event) => onValueChange?.(event.target.checked)}
    />
  ),
}));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ show: vi.fn(), error: vi.fn() }),
  ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  ToastApiProvider: ({ children }: { children: React.ReactNode }) => children,
}));
const fixture = vi.hoisted(() => ({
  installation: {
    installationId: "order-preview",
    environments: [
      { kind: "host", serverId: "demo-host", endpoint: "host.example.test", useTls: true },
    ],
  },
  client: null as unknown,
  readings: [] as unknown[],
}));
vi.mock("@/hooks/use-action-error", () => ({
  useReportActionError: () => () => undefined,
  useResetOnReconnect: () => undefined,
}));
vi.mock("@/screens/settings/use-provider-detection", () => ({
  useProviderDetection: () => [],
  useSignInSources: () => [],
}));
vi.mock("@/screens/settings/automatic-primary", () => ({
  PrimaryConnectionRow: () => null,
  AutomaticEligibilityRow: () => null,
}));
vi.mock("@/execution-installation/primary-connection", () => ({
  AUTOMATIC_PRIMARY: "automatic",
  PrimaryConnectionUnavailableError: class extends Error {},
  canMakePrimary: () => false,
  confirmAutomaticPrimary: async () => false,
  primaryConnectionUpdate: () => ({}),
  primaryConnectionAvailability: () => null,
  recordPrimaryConnection: async () => undefined,
  useAutomaticPrimary: () => ({ supported: false }),
  confirmDisablePrimary: async () => false,
  confirmPrimaryConnection: async () => false,
  isPrimaryConnection: () => false,
  usePrimaryConnection: () => ({
    primary: null,
    loaded: true,
    automatic: { supported: false },
    choose: vi.fn(),
  }),
}));
vi.mock("@/execution-installation/owner-access", () => ({
  OwnerAccessSourceContext: {},
  useOwnerAccess: () => ({ status: "unlocked" }),
}));
vi.mock("@/execution-installation/policy", () => ({
  readExecutionInstallation: () => fixture.installation,
  findInstallationEnvironment: (_installation: unknown, serverId: string) =>
    fixture.installation.environments.find((item) => item.serverId === serverId) ?? null,
  installationDefaultServerId: () => "demo-host",
  installationHostServerId: () => "demo-host",
  installationHasDev: () => false,
  installationEnvironmentKinds: () => ["host"],
  allowBrowserAutomation: () => false,
  allowClientPlugins: () => false,
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (serverId: string, feature: string) =>
    serverId === "demo-host" && feature === "accountOrderStatus",
  useHostFeatureMap: () => new Map(),
  useHostFeatureAvailabilityMap: () => new Map(),
  useHostProjectsRootMap: () => new Map(),
  hostSupportsFeature: () => false,
  selectHostFeature: () => false,
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: undefined }),
  fetchProvidersSnapshot: vi.fn(),
  prefetchProvidersSnapshot: vi.fn(),
  refreshAndApplyProvidersSnapshot: vi.fn(),
  providersSnapshotQueryKey: (serverId: string) => ["providers", serverId],
  providersSnapshotQueryRoot: () => ["providers"],
  selectorOpenRefetchDecision: () => "refetch-stale",
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: null, isLoading: false, patchConfig: vi.fn() }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: (serverId: string) => serverId === "demo-host",
  useHostRuntimeClient: (serverId: string) => (serverId === "demo-host" ? fixture.client : null),
  useHostRuntimeSnapshot: () => null,
  useHostRuntimeLastError: () => null,
  useHostRuntimeConnectionStatus: () => "connected",
  useHostRuntimeConnectionStatuses: () => new Map(),
  useHostRuntimeAgentDirectoryStatus: () => "ready",
  useHostRuntimeIsDirectoryLoading: () => false,
  useHostRegistryLoaded: () => true,
  useHosts: () => [],
  useHostConfirmation: () => null,
  useHostMutations: () => ({}),
  getHostRuntimeStore: () => ({}),
  getHostRuntimeConnectionStatusSince: () => null,
  hasConfiguredLocalDaemonOverride: () => false,
  isHostRuntimeConnected: () => true,
  isHostRuntimeDirectoryLoading: () => false,
  useHostRegistryStatus: () => "ready",
  readInitialDaemonConnectionHint: () => undefined,
  HostRuntimeController: class {
    readonly fixture = true;
  },
  HostRuntimeStore: class {
    readonly fixture = true;
  },
  __private__: {},
}));
vi.mock("@/provider-usage/use-provider-usage", () => ({
  PROVIDER_USAGE_STALE_TIME_MS: 0,
  providerUsageQueryKey: (serverId: string) => ["providerUsage", serverId],
  forceRefreshProviderUsage: vi.fn(),
  useForceProviderUsageRefresh: () => vi.fn(),
  useProviderUsage: (serverId: string) => ({
    view: {
      kind: "ready",
      payload: { providers: serverId === "demo-host" ? fixture.readings : [] },
      isRefreshing: false,
    },
    canFetch: true,
    refresh: vi.fn(),
  }),
}));

const now = Date.now();
const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
const uuid = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;

function account(
  n: number,
  providerType: string,
  local: string,
  label: string,
  order: number,
): InstallationProvider {
  return {
    id: `account/${uuid(n)}`,
    providerType,
    accountId: uuid(n),
    bindings: { "demo-host": local },
    policy: { label, enabled: true, order },
  };
}

const ANTHROPIC_1 = account(1, "claude", "claude-1", "Anthropic 1 mbs", 0);
const OPENAI_1 = account(2, "codex", "codex-1", "OpenAI 1 mbs", 1);
const ANTHROPIC_2 = account(3, "claude", "claude-2", "Anthropic 2 eg", 0);
const OPENAI_2 = account(4, "codex", "codex-2", "OpenAI 2 mb35", 1);
const GOOGLE_1 = account(5, "antigravity", "antigravity-1", "Google 1", 2);
const LITELLM: InstallationProvider = {
  id: `managed/${uuid(6)}`,
  providerType: "codex",
  accountSetup: {
    provider: "gateway",
    creationId: uuid(6),
    address: "https://litellm.example.test",
  },
  bindings: { "demo-host": `gateway-account-${uuid(6)}` },
  policy: { label: "LiteLLM", enabled: true, order: 3 },
};

function reading(providerId: string, extra: Partial<ProviderUsage>): ProviderUsage {
  return {
    providerId,
    displayName: providerId,
    status: "available",
    fetchedAt: at(-1),
    windows: [{ id: "weekly", label: "Weekly", usedPct: 100, remainingPct: 0, resetsAt: at(600) }],
    ...extra,
  } as ProviderUsage;
}

// Synthetic readings: OpenAI 1 holds credits, OpenAI 2 has none left; Anthropic 1 has extra usage
// on, Anthropic 2 (Pro) has it off; Google reports no paid mode; the gateway has no reading.
fixture.readings = [
  reading("codex-1", {
    balances: [{ id: "credits", label: "Credits", unit: "credits", remaining: 12 }],
  }),
  reading("codex-2", {
    balances: [{ id: "credits", label: "Credits", unit: "credits", remaining: 0 }],
  }),
  reading("claude-1", {
    planLabel: "Max 20x",
    details: [{ id: "extra_usage", label: "Extra usage", value: "Enabled" }],
  }),
  reading("claude-2", {
    planLabel: "Pro",
    details: [{ id: "extra_usage", label: "Extra usage", value: "Disabled" }],
  }),
  reading("antigravity-1", {}),
];

const BASE: InstallationSettings = {
  providerDefinitions: [ANTHROPIC_1, OPENAI_1, ANTHROPIC_2, OPENAI_2, GOOGLE_1, LITELLM],
  mcp: { injectIntoAgents: false },
  appendSystemPrompt: "",
  autoArchiveAfterMerge: false,
  enableTerminalAgentHooks: false,
  metadataGeneration: { providers: [] },
  pluginsEnabled: false,
  terminalProfiles: [],
  resourceExclusions: {},
  accountOrderMoves: { enabled: false, afterLast: "wait" },
};
let settings: InstallationSettings = BASE;
let revision = 7;
/** False: the coordinator predates the setting and never sends it, whatever the app asks. */
let coordinatorKnowsPaidUsage = true;
const writes: InstallationSettingsUpdate[] = [];

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

/** The coordinator's owner routes, as server.ts filters them by the request header. */
function fakeOwnerRoutes(realFetch: typeof fetch): typeof fetch {
  return async (input, options) => {
    const url = requestUrl(input);
    if (!url.includes("/api/installation/owner/")) return realFetch(input, options);
    const route = url.slice(url.indexOf("/api/installation/owner/") + 24);
    if (route === "settings" || route === "settings/read") {
      const asks = new Headers(options?.headers).get("X-Vorteo-Paid-Usage") === "1";
      expect(asks).toBe(true);
      if (route === "settings") {
        const update = JSON.parse(String(options?.body)) as InstallationSettingsUpdate;
        expect(update.expectedRevision).toBe(revision);
        writes.push(update);
        settings = { ...settings, ...update.settings };
        revision++;
      }
      const sent = { ...settings };
      if (coordinatorKnowsPaidUsage) sent.paidUsage ??= { mode: "wait", accounts: {} };
      else delete sent.paidUsage;
      return Response.json({ version: 1, revision, settings: sent, sources: {} });
    }
    if (route.startsWith("provider-secrets")) return Response.json({ definitions: [] });
    return new Response(null, { status: 404 });
  };
}

// Copied to the work folder's paid-usage-captures after the run (Vite writes only inside the repo).
const captures = ".vitest-screenshots/paid-usage";
const query = (id: string) => page.getByTestId(id).query();
const rowOf = (entry: InstallationProvider) => `settings-paid-usage-row-${entry.id}`;

async function mount() {
  const element = document.createElement("div");
  document.body.appendChild(element);
  const root = createRoot(element);
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  await act(async () =>
    root.render(
      <QueryClientProvider client={cache}>
        <main style={{ padding: "12px", fontFamily: "system-ui" }}>
          <SharedProvidersPage />
        </main>
      </QueryClientProvider>,
    ),
  );
  return () => {
    act(() => root.unmount());
    cache.clear();
    element.remove();
  };
}

test("When a plan runs out: Wait by default, then Keep going, Per account and explicit account choices", async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", fakeOwnerRoutes(fetch));
  settings = BASE;
  coordinatorKnowsPaidUsage = true;
  writes.length = 0;
  await i18n.changeLanguage("en");
  // Phone width.
  await page.viewport(390, 844);
  const unmount = await mount();
  try {
    // 1. Nothing chosen yet: Wait (no account spends credits or extra usage by itself).
    await expect.element(page.getByTestId("settings-paid-usage")).toBeVisible();
    await expect
      .element(page.getByTestId("settings-paid-usage-hint"))
      .toHaveTextContent(
        "Default: accounts wait for their plan to reset unless you pick one yourself.",
      );
    expect(query("settings-paid-usage-wait")?.getAttribute("aria-checked")).toBe("true");
    for (const entry of [OPENAI_1, ANTHROPIC_1, OPENAI_2, ANTHROPIC_2, GOOGLE_1, LITELLM])
      expect(query(rowOf(entry))).toBeNull();
    await page.screenshot({ path: `${captures}/1-wait-default.png` });

    // 2. Keep going: one line says Claude extra usage is billed; no per-account choices.
    await page.getByTestId("settings-paid-usage-keep-going").click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0]!.settings.paidUsage).toEqual({ mode: "keep-going", accounts: {} });
    await expect
      .element(page.getByTestId("settings-paid-usage-hint"))
      .toHaveTextContent("Includes Claude extra usage, which is billed.");
    expect(query(rowOf(OPENAI_1))).toBeNull();
    expect(query(rowOf(ANTHROPIC_1))).toBeNull();
    await page.screenshot({ path: `${captures}/2-keep-going.png` });

    // 3. Per account: only readable accounts show a choice, and BOTH OpenAI 1 and Anthropic 1
    // default to "Only if I pick" until the owner explicitly opts an account in.
    await page.getByTestId("settings-paid-usage-per-account").click();
    await expect.poll(() => writes.length).toBe(2);
    expect(writes[1]!.settings.paidUsage).toEqual({ mode: "per-account", accounts: {} });
    await expect.element(page.getByTestId(rowOf(OPENAI_1))).toBeVisible();
    expect(query(rowOf(ANTHROPIC_1))).not.toBeNull();
    for (const none of [OPENAI_2, ANTHROPIC_2, GOOGLE_1, LITELLM])
      expect(query(rowOf(none))).toBeNull();
    expect(query(`settings-paid-usage-use-${OPENAI_1.id}`)?.textContent).toBe("Use credits");
    expect(query(`settings-paid-usage-use-${ANTHROPIC_1.id}`)?.textContent).toBe("Use extra usage");
    expect(query(`settings-paid-usage-pick-${OPENAI_1.id}`)?.getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(query(`settings-paid-usage-pick-${ANTHROPIC_1.id}`)?.getAttribute("aria-checked")).toBe(
      "true",
    );
    await expect
      .element(page.getByTestId("settings-paid-usage-hint"))
      .toHaveTextContent("Accounts default to Only if I pick until you allow spending.");
    await page.screenshot({ path: `${captures}/3-per-account-default-pick.png` });

    // 4. Opting Anthropic 1 into Use extra usage saves under its definition id.
    await page.getByTestId(`settings-paid-usage-use-${ANTHROPIC_1.id}`).click();
    await expect.poll(() => writes.length).toBe(3);
    expect(writes[2]!.settings.paidUsage).toEqual({
      mode: "per-account",
      accounts: { [ANTHROPIC_1.id]: "use" },
    });
    await expect
      .poll(() => query(`settings-paid-usage-use-${ANTHROPIC_1.id}`)?.getAttribute("aria-checked"))
      .toBe("true");
    await page.screenshot({ path: `${captures}/4-per-account-chosen.png` });

    // 5. Switching back to Wait preserves accounts map / clears active spending.
    await page.getByTestId("settings-paid-usage-wait").click();
    await expect.poll(() => writes.length).toBe(4);
    expect(writes[3]!.settings.paidUsage?.mode).toBe("wait");
    await expect.poll(() => query(rowOf(OPENAI_1))).toBeNull();
  } finally {
    unmount();
    vi.unstubAllGlobals();
  }
}, 60000);

test("a coordinator from before the setting: no block, and nothing it could not keep", async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", fakeOwnerRoutes(fetch));
  settings = BASE;
  coordinatorKnowsPaidUsage = false;
  writes.length = 0;
  await i18n.changeLanguage("en");
  await page.viewport(390, 844);
  const unmount = await mount();
  try {
    await expect.element(page.getByTestId("shared-providers")).toBeVisible();
    expect(query("settings-paid-usage")).toBeNull();
    expect(writes).toEqual([]);
  } finally {
    unmount();
    vi.unstubAllGlobals();
  }
}, 60000);
