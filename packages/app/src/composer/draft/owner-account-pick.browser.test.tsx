import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page } from "vitest/browser";

// S3 at the door the app really uses. The real new-thread draft (useAgentInputDraft, its form
// state and reducer), the real draft controls with their inline profile menu and the real profile
// picker, and the workspace tab's real create request. Only the data sources are stand-ins: the
// host connection, the provider list, the daemon config, the saved profiles and the settings.

const env = vi.hoisted(() => ({
  created: [] as unknown[],
  calls: [] as string[],
  settings: { workspaceDefaults: { account: null as string | null, profilesByAccount: {} } },
  formPreferences: {} as Record<string, unknown>,
  /** The shared profile list's default and order, as the draft reads it (useLibraryStartState). */
  library: undefined as { defaultProfileId: string | null; order: string[] } | undefined,
  libraryLoading: false,
  libraryListeners: new Set<() => void>(),
  setLibraryState(
    library: { defaultProfileId: string | null; order: string[] } | undefined,
    loading = false,
  ) {
    env.library = library;
    env.libraryLoading = loading;
    for (const listener of env.libraryListeners) listener();
  },
  lastUsed: { version: 1 } as Record<string, unknown>,
  lastUsedItems: new Map<string, string>(),
  providers: [
    "claude-home",
    "claude-work",
    "codex-team",
    "gateway-studio",
    "gateway-account-studio",
  ],
  snapshot: null as unknown,
  /**
   * Set by a test: the fake daemon's refusal of a create on an account, in the daemon's own words
   * (feat/profiles-fix-launch 284e3c8e7: a pressed account is judged first, never another tried).
   */
  refusals: {} as Record<string, string>,
  profiles: [
    {
      id: "shared-profile/claude/deep-work",
      name: "Deep work",
      provider: "claude",
      model: "fable-5.2",
    },
    {
      id: "shared-profile/claude/planner",
      name: "Planner",
      provider: "claude",
      model: "fable-5.2",
    },
  ],
}));

const fakeClient = vi.hoisted(
  () =>
    new Proxy({} as Record<string, unknown>, {
      get(_target, key) {
        if (key === "then") return undefined;
        if (key === "listNodes") return async () => [];
        if (key === "supportsAgentProfileNodeAccess") return () => true;
        if (key === "createAgent")
          return async (options: { config: { provider: string; profileId?: string } }) => {
            env.created.push(options);
            const refusal = env.refusals[options.config.provider];
            if (refusal) throw new Error(refusal);
            return {
              id: "agent-1",
              provider: options.config.provider,
              ...(options.config.profileId
                ? { profile: { id: options.config.profileId, name: "Profile" } }
                : {}),
            };
          };
        return async () => {
          env.calls.push(String(key));
          return {};
        };
      },
    }),
);

// Every name the app imports from host-runtime (listed from the app's imports of it when this
// was written; add any new one), and synchronous on purpose. Never give
// both host-runtime and use-providers-snapshot an importOriginal factory: each real module imports
// the other's mock, so the two factories wait on each other and the file hangs before any test
// runs (10 December, found with started/finished markers). Only the hooks this test relies on
// return real values.
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => undefined,
  hasConfiguredLocalDaemonOverride: () => false,
  isHostRuntimeConnected: () => true,
  isHostRuntimeDirectoryLoading: () => false,
  useHostConfirmation: () => undefined,
  useHostMutations: () => undefined,
  useHostRegistryLoaded: () => true,
  useHostRegistryStatus: () => undefined,
  useHostRuntimeAgentDirectoryStatus: () => undefined,
  useHostRuntimeClient: () => fakeClient,
  useHostRuntimeConnectionStatus: () => "online",
  useHostRuntimeConnectionStatuses: (ids: readonly string[]) =>
    new Map(ids.map((id) => [id, "online"])),
  useHostRuntimeIsConnected: () => true,
  useHostRuntimeLastError: () => null,
  useHostRuntimeSnapshot: () => undefined,
  useHosts: () => [{ serverId: "srv-1", label: "Host" }],
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: {
      providers: {
        "claude-home": { extends: "claude", label: "Home" },
        "claude-work": { extends: "claude", label: "Work" },
        "codex-team": { extends: "codex", label: "Team" },
        "gateway-studio": { extends: "claude", label: "Studio", gateway: { id: "studio" } },
        // A pay-per-use gateway (the app's rule: a gateway-account- id) whose catalog fits the
        // shared Claude profiles.
        "gateway-account-studio": {
          extends: "claude",
          label: "Studio gateway",
          gateway: { id: "studio-gateway" },
        },
      },
    },
    isLoading: false,
    patchConfig: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-providers-snapshot", async (importOriginal) => {
  const model = (provider: string, id: string) => ({
    provider,
    id,
    label: id,
    isDefault: true,
    defaultThinkingOptionId: "high",
    thinkingOptions: [{ id: "high", label: "High", isDefault: true }],
  });
  const entry = (provider: string, label: string, modelId: string) => ({
    provider,
    label,
    status: "ready",
    enabled: true,
    models: [model(provider, modelId)],
    modes: [{ id: "default", label: "Default" }],
  });
  const entries = [
    entry("claude-home", "Home", "fable-5.2"),
    entry("claude-work", "Work", "fable-5.2"),
    entry("codex-team", "Team", "astra"),
    // A gateway whose catalog has none of the shared Claude profiles' models.
    entry("gateway-studio", "Studio", "studio-large"),
  ];
  const all = [...entries, entry("gateway-account-studio", "Studio gateway", "fable-5.2")];
  const snapshotOf = () => ({
    entries: all.filter((item) => env.providers.includes(item.provider)),
    isLoading: false,
    isFetching: false,
    isRefreshing: false,
    error: null,
    supportsSnapshot: true,
    refresh: async () => undefined,
    refetchIfStale: () => undefined,
  });
  let key = "";
  // One stable object while the providers stay the same, as the real query returns.
  const current = () => {
    if (key !== env.providers.join()) {
      key = env.providers.join();
      env.snapshot = snapshotOf();
    }
    return env.snapshot;
  };
  return {
    ...(await importOriginal<typeof import("@/hooks/use-providers-snapshot")>()),
    useProvidersSnapshot: () => current(),
  };
});
vi.mock("@/agent-profiles/internal/use-agent-profiles", () => ({
  useAgentProfiles: () => ({
    profiles: env.profiles,
    legacyProfiles: [],
    supportsSharedPreferences: true,
    // As the daemon reports it whenever shared profiles exist (accountIndependentProfiles):
    // a shared profile names a provider type and is offered on every account of that type.
    accountIndependent: true,
    isSupported: true,
    supportsLaunch: true,
    saveProfiles: vi.fn(),
  }),
}));
vi.mock("@/execution-installation/library-start", () => ({
  useLibraryStart: () => env.library,
  useLibraryStartState: () => {
    const [, bump] = React.useState(0);
    React.useEffect(() => {
      const listener = () => bump((n) => n + 1);
      env.libraryListeners.add(listener);
      return () => {
        env.libraryListeners.delete(listener);
      };
    }, []);
    return { library: env.library, isLoading: env.libraryLoading };
  },
}));
vi.mock("@/agent-profiles/use-preset-data", () => ({
  usePresetData: () => ({
    view: { kind: "error", message: "No usage in this test" },
    resetCounts: new Map(),
    resetLoadingProviders: new Set(),
  }),
}));
vi.mock("@/hooks/use-settings", async (importOriginal) => {
  return {
    ...(await importOriginal<typeof import("@/hooks/use-settings")>()),
    useAppSettings: () => ({ settings: env.settings, isLoading: false }),
  };
});
vi.mock("@/hooks/use-form-preferences", async (importOriginal) => {
  let result = { preferences: {}, isLoading: false, updatePreferences: async () => ({}) };
  return {
    ...(await importOriginal<typeof import("@/hooks/use-form-preferences")>()),
    useFormPreferences: () => {
      if (result.preferences !== env.formPreferences) {
        const preferences = env.formPreferences;
        result = { preferences, isLoading: false, updatePreferences: async () => preferences };
      }
      return result;
    },
  };
});
vi.mock("@/provider-usage/use-account-order", () => ({
  useAccountOrderStatus: () => ({ supported: false, status: null, error: null }),
}));
vi.mock("@/create-agent-preferences/last-used-profile", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/create-agent-preferences/last-used-profile")>();
  const storage = {
    getItem: async (key: string) => env.lastUsedItems.get(key) ?? null,
    setItem: async (key: string, value: string) => void env.lastUsedItems.set(key, value),
    removeItem: async (key: string) => void env.lastUsedItems.delete(key),
  };
  return {
    ...actual,
    useLastUsedProfile: () => ({ lastUsed: env.lastUsed, isLoading: false }),
    rememberLaunchedProfile: async (
      _client: unknown,
      profileId: string | undefined,
      provider: string | undefined,
    ) => {
      env.lastUsed = await actual.recordLastUsedProfile(profileId, provider, storage);
    },
  };
});
// The real toast module imports ToastAndroid, which React Native for web lacks.
vi.mock("@/contexts/toast-context", () => ({
  ToastProvider: ({ children }: { children?: unknown }) => children,
  ToastApiProvider: ({ children }: { children?: unknown }) => children,
  useToast: () => ({ show: () => {}, error: () => {} }),
}));
// Every name the app imports from expo-router.
vi.mock("expo-router", () => {
  const navigate = { push: vi.fn(), replace: vi.fn(), back: vi.fn(), navigate: vi.fn() };
  return {
    router: navigate,
    useRouter: () => navigate,
    usePathname: () => "/",
    useLocalSearchParams: () => ({}),
    useGlobalSearchParams: () => ({}),
    useFocusEffect: () => {},
    useRootNavigationState: () => ({ key: "root" }),
    useNavigationContainerRef: () => ({ current: null }),
    Redirect: () => null,
    Stack: Object.assign(() => null, { Screen: () => null }),
    ExpoRoot: () => null,
  };
});

import { useAgentInputDraft } from "./input-draft";
import { submitDraftCreateRequest } from "./workspace-tab";
import { DraftAgentControls } from "@/composer/agent-controls";
import { standingAccountDecisions } from "@/composer/agent-controls/standing-account";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";

type Draft = ReturnType<typeof useAgentInputDraft>;
let latest: Draft | null = null;

function NewThread({ draftKey = "draft:owner-account-pick" }: { draftKey?: string }) {
  const draft = useAgentInputDraft({
    draftKey,
    composer: { initialServerId: "srv-1", isVisible: true, lockedWorkingDir: "/work" },
  });
  latest = draft;
  return draft.composerState ? (
    <DraftAgentControls {...draft.composerState.agentControls} isCompactLayout={false} />
  ) : null;
}

function composer() {
  const state = latest?.composerState;
  if (!state) throw new Error("the draft has no composer state");
  return state;
}

/** The workspace tab's own submit path for this draft. */
function submitDraft() {
  const state = composer();
  return submitDraftCreateRequest({
    attempt: { clientMessageId: "message-1" },
    draftId: "draft:owner-account-pick",
    serverId: "srv-1",
    text: "hello",
    cwd: "/work",
    client: fakeClient as unknown as DaemonClient,
    workspaceDirectory: "/work",
    workspaceId: "workspace-1",
    autoSubmitConfig: null,
    composerState: state,
    hostDisconnectedMessage: "disconnected",
    selectModelMessage: "select a model",
  });
}

/** The create request the workspace tab sends for this draft, through its own submit path. */
async function createRequest(): Promise<{ config: Record<string, unknown> }> {
  env.created.length = 0;
  await submitDraft();
  expect(env.created).toHaveLength(1);
  return env.created[0] as { config: Record<string, unknown> };
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function mountDraft(draftKey: string) {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  latest = null;
  await page.viewport(1280, 900);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await renderDraft(draftKey);
}

let cache: QueryClient | undefined;
async function renderDraft(draftKey: string) {
  cache ??= new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root!.render(
      <QueryClientProvider client={cache!}>
        <NewThread draftKey={draftKey} />
      </QueryClientProvider>,
    );
  });
}

/** The next new thread: the first one is closed, a fresh draft opens. */
async function nextDraft(draftKey: string) {
  act(() => root?.unmount());
  container?.remove();
  await mountDraft(draftKey);
}

beforeEach(() => {
  env.settings = { workspaceDefaults: { account: null, profilesByAccount: {} } };
  env.formPreferences = {};
  env.lastUsed = { version: 1 };
  env.lastUsedItems.clear();
  env.providers = [
    "claude-home",
    "claude-work",
    "codex-team",
    "gateway-studio",
    "gateway-account-studio",
  ];
  standingAccountDecisions.remembered = "run-on-gateway";
  env.refusals = {};
  cache = undefined;
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  vi.unstubAllGlobals();
  standingAccountDecisions.remembered = "run-on-gateway";
});

describe("a first new thread", () => {
  beforeEach(async () => {
    await mountDraft("draft:owner-account-pick");
    // The start rule puts a new draft on the first account's own defaults.
    await expect.poll(() => latest?.composerState?.selectedProvider).toBe("claude-home");
  });

  test("an account the start rule filled in is not the owner's pick", async () => {
    expect(composer().accountChosenByOwner).toBe(false);
    const request = await createRequest();
    expect(request.config.provider).toBe("claude-home");
    expect(request.config).not.toHaveProperty("accountChosenByOwner");
  });

  test("pressing an account in the menu makes it the owner's pick, and the request carries it", async () => {
    await page.getByTestId("preset-account-claude-work").click();
    await expect.poll(() => composer().selectedProvider).toBe("claude-work");
    expect(composer().accountChosenByOwner).toBe(true);
    const request = await createRequest();
    expect(request.config).toMatchObject({ provider: "claude-work", accountChosenByOwner: true });
  });

  test("a profile pressed after the owner pressed its account keeps the pick", async () => {
    await page.getByTestId("preset-account-claude-work").click();
    await expect.poll(() => composer().selectedProvider).toBe("claude-work");
    await page.getByTestId("preset-row-shared-profile/claude/planner").click();
    await expect.poll(() => composer().selectedProfileId).toBe("shared-profile/claude/planner");
    expect(composer().selectedProvider).toBe("claude-work");
    expect(composer().accountChosenByOwner).toBe(true);
    const request = await createRequest();
    expect(request.config).toMatchObject({
      provider: "claude-work",
      profileId: "shared-profile/claude/planner",
      accountChosenByOwner: true,
    });
  });

  test("a profile pressed on the account the start rule chose is not an account pick", async () => {
    await page.getByTestId("preset-row-shared-profile/claude/planner").click();
    await expect.poll(() => composer().selectedProfileId).toBe("shared-profile/claude/planner");
    expect(composer().accountChosenByOwner).toBe(false);
    const request = await createRequest();
    expect(request.config).toMatchObject({ profileId: "shared-profile/claude/planner" });
    expect(request.config).not.toHaveProperty("accountChosenByOwner");
  });

  test("an account with no saved profiles starts on its defaults as the owner's pick", async () => {
    await page.getByTestId("preset-account-codex-team").click();
    await expect.poll(() => composer().selectedProvider).toBe("codex-team");
    expect(composer().accountChosenByOwner).toBe(true);
    // "Use account defaults" on the same account keeps it the owner's pick.
    await page.getByTestId("preset-account-defaults").click();
    expect(composer().accountChosenByOwner).toBe(true);
    const request = await createRequest();
    expect(request.config).toMatchObject({ provider: "codex-team", accountChosenByOwner: true });
  });

  test("a gateway account no saved profile fits is selected on its defaults as the owner's pick", async () => {
    await page.getByTestId("preset-account-gateway-studio").click();
    await expect.poll(() => composer().selectedProvider).toBe("gateway-studio");
    expect(composer().selectedProfileId).toBeUndefined();
    expect(composer().accountChosenByOwner).toBe(true);
    await expect
      .element(page.getByTestId("preset-no-compatible-profiles"))
      .toHaveTextContent(/starts with the account default model and settings/);
    const request = await createRequest();
    expect(request.config).toMatchObject({
      provider: "gateway-studio",
      accountChosenByOwner: true,
    });
    expect(request.config).not.toHaveProperty("profileId");
  });
});

// The owner's standing choices: the pay-per-use account the last thread ran on, under "Last used
// overall", and the workspace default account. Each is sent as accountChosenByOwner: true; the
// reason ("remembered", "workspace-default") stays in the draft controls.
const GATEWAY = "gateway-account-studio";

/** A first thread on the gateway: pressed in the menu, sent, recorded as the daemon reports it. */
async function launchOnGateway() {
  await mountDraft("draft:first");
  await expect.poll(() => latest?.composerState?.selectedProvider).toBeTruthy();
  await page.getByTestId(`preset-account-${GATEWAY}`).click();
  await expect.poll(() => composer().selectedProvider).toBe(GATEWAY);
  await createRequest();
  // The workspace tab records the launch without waiting for it; wait for it here.
  await expect.poll(() => env.lastUsed).toMatchObject({ overallAccount: GATEWAY });
}

describe("the remembered pay-per-use account", () => {
  test("the next thread opens on the gateway with its profile, as the owner's pick", async () => {
    // As in the live trace: the last-used account already fills the gateway in.
    env.formPreferences = { provider: GATEWAY };
    await launchOnGateway();
    await nextDraft("draft:second");
    await expect.poll(() => composer().selectedProfileId).toBe(env.lastUsed.overall);
    expect(composer().selectedProvider).toBe(GATEWAY);
    expect(composer().accountChosenByOwner).toBe(true);
    await expect
      .element(page.getByTestId("preset-account-note"))
      .toHaveTextContent("Used last. This account is paid per use.");
    const request = await createRequest();
    expect(request.config).toMatchObject({ provider: GATEWAY, accountChosenByOwner: true });
  });

  test("it also holds when the start rule opens the draft", async () => {
    await launchOnGateway();
    await nextDraft("draft:second");
    await expect.poll(() => composer().selectedProvider).toBe(GATEWAY);
    expect(composer().accountChosenByOwner).toBe(true);
  });

  test("under Last used subscription the next thread opens on a subscription account", async () => {
    env.formPreferences = { newThreadProvider: "subscription" };
    await launchOnGateway();
    await nextDraft("draft:second");
    await expect.poll(() => composer().selectedProvider).toBeTruthy();
    expect(composer().selectedProvider).not.toBe(GATEWAY);
    expect(composer().accountChosenByOwner).toBe(false);
    expect((await createRequest()).config).not.toHaveProperty("accountChosenByOwner");
  });

  test("a thread on a subscription account clears it; the start rule decides as before", async () => {
    await launchOnGateway();
    await nextDraft("draft:subscription");
    await page.getByTestId("preset-account-claude-work").click();
    await expect.poll(() => composer().selectedProvider).toBe("claude-work");
    await createRequest();
    await expect.poll(() => env.lastUsed).not.toHaveProperty("overallAccount");
    await nextDraft("draft:third");
    await expect.poll(() => composer().selectedProfileId).toBeTruthy();
    expect(composer().accountChosenByOwner).toBe(false);
    expect((await createRequest()).config).not.toHaveProperty("accountChosenByOwner");
  });

  test("a remembered gateway that is gone falls back, without the owner's pick", async () => {
    await launchOnGateway();
    env.providers = env.providers.filter((provider) => provider !== GATEWAY);
    await nextDraft("draft:second");
    await expect.poll(() => composer().selectedProvider).toBeTruthy();
    expect(composer().selectedProvider).not.toBe(GATEWAY);
    expect(composer().accountChosenByOwner).toBe(false);
    expect((await createRequest()).config).not.toHaveProperty("accountChosenByOwner");
  });

  // No automatic refill exists after a standing choice: the form treats an applied profile's
  // account as chosen and never re-resolves it. The draft leaves the account only by a press.
  test("a press elsewhere clears the line, and the flag follows the press", async () => {
    await launchOnGateway();
    await nextDraft("draft:second");
    await expect.element(page.getByTestId("preset-account-note")).toBeVisible();
    await page.getByTestId("preset-account-claude-work").click();
    await expect.poll(() => composer().selectedProvider).toBe("claude-work");
    expect(composer().accountChosenByOwner).toBe(true);
    await expect.element(page.getByTestId("preset-account-note")).not.toBeInTheDocument();
    const request = await createRequest();
    expect(request.config).toMatchObject({ provider: "claude-work", accountChosenByOwner: true });
  });

  test("a new draft decides afresh from what was last launched, not from the last draft", async () => {
    await launchOnGateway();
    await nextDraft("draft:second");
    await page.getByTestId("preset-account-claude-work").click();
    await expect.poll(() => composer().selectedProvider).toBe("claude-work");
    // Left without sending: the last launch is still the gateway, so the next draft stands there.
    await nextDraft("draft:third");
    await expect.poll(() => composer().selectedProvider).toBe(GATEWAY);
    await expect.element(page.getByTestId("preset-account-note")).toBeVisible();
    // Sent on Work: the gateway is forgotten, and the next draft follows the start rule.
    await page.getByTestId("preset-account-claude-work").click();
    await expect.poll(() => composer().selectedProvider).toBe("claude-work");
    await createRequest();
    await expect.poll(() => env.lastUsed).not.toHaveProperty("overallAccount");
    await nextDraft("draft:fourth");
    await expect.poll(() => composer().selectedProfileId).toBeTruthy();
    expect(composer().accountChosenByOwner).toBe(false);
  });

  /** Send on the second draft, standing on the gateway, after the daemon's state has changed. */
  async function sendRefused(message: string) {
    env.refusals[GATEWAY] = message;
    env.created.length = 0;
    // The app sends the owner's pick and shows the daemon's answer as it is (the workspace tab
    // reports a create error with its message); it tries no other account.
    await expect(submitDraft()).rejects.toThrow(message);
    expect(env.created).toHaveLength(1);
    expect((env.created[0] as { config: Record<string, unknown> }).config).toMatchObject({
      provider: GATEWAY,
      accountChosenByOwner: true,
    });
  }

  test("Send after the remembered gateway was removed is refused, and nothing launches elsewhere", async () => {
    await launchOnGateway();
    await nextDraft("draft:second");
    await expect.poll(() => composer().selectedProvider).toBe(GATEWAY);
    env.providers = env.providers.filter((provider) => provider !== GATEWAY);
    await renderDraft("draft:second");
    // The draft stays on the gateway (no automatic refill after a standing choice).
    expect(composer().selectedProvider).toBe(GATEWAY);
    // A removed account has no label left on the daemon, so it is named by its id.
    await sendRefused(
      "The account you picked (gateway-account-studio) isn't available any more. Pick another account.",
    );
  });

  test("Send after the remembered gateway was turned off is refused, and nothing launches elsewhere", async () => {
    await launchOnGateway();
    await nextDraft("draft:second");
    await expect.poll(() => composer().selectedProvider).toBe(GATEWAY);
    await sendRefused("Studio gateway is turned off.");
  });

  test('switch "order-decides": the profile only, the account left to the order', async () => {
    standingAccountDecisions.remembered = "order-decides";
    await launchOnGateway();
    await nextDraft("draft:second");
    await expect.poll(() => composer().selectedProfileId).toBe(env.lastUsed.overall);
    expect(composer().accountChosenByOwner).toBe(false);
    expect((await createRequest()).config).not.toHaveProperty("accountChosenByOwner");
  });
});

// A workspace default account is no longer used: a stored one is ignored, and the account order
// and "New threads open on" decide.
describe("a stored workspace default account", () => {
  test("is ignored: the account order decides, without the owner's pick", async () => {
    env.settings = { workspaceDefaults: { account: "claude-work", profilesByAccount: {} } };
    await mountDraft("draft:workspace");
    await expect.poll(() => latest?.composerState?.selectedProvider).toBe("claude-home");
    expect(composer().accountChosenByOwner).toBe(false);
    const request = await createRequest();
    expect(request.config).toMatchObject({ provider: "claude-home" });
    expect(request.config).not.toHaveProperty("accountChosenByOwner");
  });

  test("does not override the remembered pay-per-use account", async () => {
    await launchOnGateway();
    env.settings = { workspaceDefaults: { account: "claude-work", profilesByAccount: {} } };
    await nextDraft("draft:workspace");
    await expect.poll(() => composer().selectedProvider).toBe(GATEWAY);
    expect(composer().accountChosenByOwner).toBe(true);
    await expect
      .element(page.getByTestId("preset-account-note"))
      .toHaveTextContent("Used last. This account is paid per use.");
  });

  test("a stored pay-per-use one is neither used nor shown", async () => {
    env.settings = { workspaceDefaults: { account: GATEWAY, profilesByAccount: {} } };
    await mountDraft("draft:workspace");
    await expect.poll(() => latest?.composerState?.selectedProvider).toBe("claude-home");
    expect(composer().accountChosenByOwner).toBe(false);
    await expect.element(page.getByTestId("preset-account-note")).not.toBeInTheDocument();
  });

  test("with no workspace default the flag is absent, as before", async () => {
    await mountDraft("draft:workspace");
    await expect.poll(() => latest?.composerState?.selectedProvider).toBe("claude-home");
    expect(composer().accountChosenByOwner).toBe(false);
  });

  test("one that is gone changes nothing, without the owner's pick", async () => {
    env.settings = { workspaceDefaults: { account: "claude-gone", profilesByAccount: {} } };
    await mountDraft("draft:workspace");
    await expect.poll(() => latest?.composerState?.selectedProvider).toBeTruthy();
    expect(composer().accountChosenByOwner).toBe(false);
    expect((await createRequest()).config).not.toHaveProperty("accountChosenByOwner");
  });
});

describe("a stored per-account default profile", () => {
  const DEEP_WORK = "shared-profile/claude/deep-work";
  const PLANNER = "shared-profile/claude/planner";
  const CODEX_FIRST = "shared-profile/codex/reviewer";
  const CODEX_GROUP_DEFAULT = "shared-profile/codex/builder";
  const library = env.profiles;
  /**
   * Planner is the shared list's one default. The daemon's per-provider rows mark it too, as the
   * Claude group's default (provider-preferences.ts, isDefault from defaultWorkflowId).
   */
  const plannerIsLibraryDefault = () => {
    env.profiles = library.map((profile) =>
      profile.id === PLANNER ? { ...profile, isDefault: true } : profile,
    );
    env.library = { defaultProfileId: PLANNER, order: library.map((profile) => profile.id) };
  };
  /**
   * Two Codex profiles after the Claude ones; the Codex group keeps its own stored default, its
   * second profile (only the default's own type gets the list's default on save).
   */
  const withCodexGroupDefault = () => {
    plannerIsLibraryDefault();
    const codex = [
      { id: CODEX_FIRST, name: "Reviewer", provider: "codex", model: "astra" },
      {
        id: CODEX_GROUP_DEFAULT,
        name: "Builder",
        provider: "codex",
        model: "astra",
        isDefault: true,
      },
    ];
    env.profiles = [...env.profiles, ...codex];
    env.library = {
      defaultProfileId: PLANNER,
      order: env.profiles.map((profile) => profile.id),
    };
  };

  afterEach(() => {
    env.profiles = library;
    env.library = undefined;
    env.libraryLoading = false;
  });

  test("pressing the account lands on the library's default profile, not the stored one", async () => {
    plannerIsLibraryDefault();
    env.settings = {
      workspaceDefaults: { account: null, profilesByAccount: { "claude-work": DEEP_WORK } },
    };
    await mountDraft("draft:account-profile");
    await expect.poll(() => latest?.composerState?.selectedProvider).toBeTruthy();
    await page.getByTestId("preset-account-claude-work").click();
    await expect.poll(() => composer().selectedProvider).toBe("claude-work");
    await expect.poll(() => composer().selectedProfileId).toBe(PLANNER);
    expect(composer().accountChosenByOwner).toBe(true);
    const request = await createRequest();
    expect(request.config).toMatchObject({ provider: "claude-work", profileId: PLANNER });
  });

  test("with no library default, pressing the account lands on the first profile that fits", async () => {
    env.settings = {
      workspaceDefaults: { account: null, profilesByAccount: { "claude-work": PLANNER } },
    };
    await mountDraft("draft:account-profile");
    await expect.poll(() => latest?.composerState?.selectedProvider).toBeTruthy();
    await page.getByTestId("preset-account-claude-work").click();
    await expect.poll(() => composer().selectedProvider).toBe("claude-work");
    await expect.poll(() => composer().selectedProfileId).toBe(DEEP_WORK);
  });

  test("a draft on an account with no profile chosen starts on the library's default profile", async () => {
    plannerIsLibraryDefault();
    env.settings = {
      workspaceDefaults: { account: null, profilesByAccount: { "claude-work": DEEP_WORK } },
    };
    // The last-used account fills the account in, with no profile.
    env.formPreferences = { provider: "claude-work" };
    await mountDraft("draft:account-profile");
    await expect.poll(() => latest?.composerState?.selectedProfileId).toBe(PLANNER);
    expect(composer().selectedProvider).toBe("claude-work");
  });

  test("the profile used last still wins over the library's default", async () => {
    plannerIsLibraryDefault();
    env.settings = { workspaceDefaults: { account: null, profilesByAccount: {} } };
    await mountDraft("draft:first");
    await expect.poll(() => latest?.composerState?.selectedProvider).toBeTruthy();
    await page.getByTestId("preset-account-claude-work").click();
    await page.getByTestId(`preset-row-${DEEP_WORK}`).click();
    await expect.poll(() => composer().selectedProfileId).toBe(DEEP_WORK);
    await createRequest();
    await expect.poll(() => env.lastUsed).toMatchObject({ overall: DEEP_WORK });
    await nextDraft("draft:second");
    await expect.poll(() => composer().selectedProfileId).toBe(DEEP_WORK);
  });

  test("pressing a Codex account lands on its first profile in the list's order, not its group default", async () => {
    withCodexGroupDefault();
    await mountDraft("draft:account-profile");
    await expect.poll(() => latest?.composerState?.selectedProvider).toBeTruthy();
    await page.getByTestId("preset-account-codex-team").click();
    await expect.poll(() => composer().selectedProvider).toBe("codex-team");
    await expect.poll(() => composer().selectedProfileId).toBe(CODEX_FIRST);
    const request = await createRequest();
    expect(request.config).toMatchObject({ provider: "codex-team", profileId: CODEX_FIRST });
  });

  test("a draft on an account with no profile chosen waits for the library query before picking a default", async () => {
    env.settings = {
      workspaceDefaults: { account: null, profilesByAccount: { "claude-work": DEEP_WORK } },
    };
    env.formPreferences = { provider: "claude-work" };
    env.library = undefined;
    env.libraryLoading = true;
    await mountDraft("draft:cold-start-library");
    await expect.poll(() => latest?.composerState?.selectedProvider).toBe("claude-work");
    // Must not prematurely lock in DEEP_WORK (fitting[0]) while the shared library is still loading.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(composer().selectedProfileId).toBeUndefined();

    // Once the shared library resolves, the draft lands on the library's default (PLANNER).
    const order = env.profiles.map((profile) => profile.id);
    await act(async () => {
      env.setLibraryState({ defaultProfileId: PLANNER, order }, false);
    });
    await expect.poll(() => composer().selectedProfileId).toBe(PLANNER);
    expect(composer().selectedProvider).toBe("claude-work");
  });

  test("without the shared list (owner access locked), a group default still does not decide", async () => {
    withCodexGroupDefault();
    env.library = undefined;
    await mountDraft("draft:account-profile");
    await expect.poll(() => latest?.composerState?.selectedProvider).toBeTruthy();
    await page.getByTestId("preset-account-codex-team").click();
    await expect.poll(() => composer().selectedProvider).toBe("codex-team");
    await expect.poll(() => composer().selectedProfileId).toBe(CODEX_FIRST);
  });
});
