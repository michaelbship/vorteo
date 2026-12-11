import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";

// S3 at the door the app really uses. The real new-thread draft (useAgentInputDraft, its form
// state and reducer), the real draft controls with their inline profile menu and the real profile
// picker, and the workspace tab's real create request. Only the data sources are stand-ins: the
// host connection, the provider list, the daemon config, the saved profiles and the settings.

const env = vi.hoisted(() => ({
  created: [] as unknown[],
  calls: [] as string[],
  profiles: [
    {
      id: "shared-profile/claude/fable-h",
      name: "Fable H",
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
        if (key === "createAgent")
          return async (options: { config: { provider: string; profileId?: string } }) => {
            env.created.push(options);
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
  const result = {
    entries,
    isLoading: false,
    isFetching: false,
    isRefreshing: false,
    error: null,
    supportsSnapshot: true,
    refresh: async () => undefined,
    refetchIfStale: () => undefined,
  };
  return {
    ...(await importOriginal<typeof import("@/hooks/use-providers-snapshot")>()),
    useProvidersSnapshot: () => result,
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
vi.mock("@/agent-profiles/use-preset-data", () => ({
  usePresetData: () => ({
    view: { kind: "error", message: "No usage in this test" },
    resetCounts: new Map(),
    resetLoadingProviders: new Set(),
  }),
}));
vi.mock("@/hooks/use-settings", async (importOriginal) => {
  const settings = { workspaceDefaults: { account: null, profilesByAccount: {} } };
  return {
    ...(await importOriginal<typeof import("@/hooks/use-settings")>()),
    useAppSettings: () => ({ settings, isLoading: false }),
  };
});
vi.mock("@/hooks/use-form-preferences", async (importOriginal) => {
  const preferences = {};
  const result = {
    preferences,
    isLoading: false,
    updatePreferences: async () => preferences,
  };
  return {
    ...(await importOriginal<typeof import("@/hooks/use-form-preferences")>()),
    useFormPreferences: () => result,
  };
});
vi.mock("@/provider-usage/use-account-order", () => ({
  useAccountOrderStatus: () => ({ supported: false, status: null, error: null }),
}));
vi.mock("@/create-agent-preferences/last-used-profile", async (importOriginal) => {
  const lastUsed = { version: 1 };
  return {
    ...(await importOriginal<typeof import("@/create-agent-preferences/last-used-profile")>()),
    useLastUsedProfile: () => ({ lastUsed, isLoading: false }),
    rememberLaunchedProfile: async () => undefined,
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
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";

type Draft = ReturnType<typeof useAgentInputDraft>;
let latest: Draft | null = null;

function NewThread() {
  const draft = useAgentInputDraft({
    draftKey: "draft:owner-account-pick",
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

/** The create request the workspace tab sends for this draft, through its own submit path. */
async function createRequest(): Promise<{ config: Record<string, unknown> }> {
  env.created.length = 0;
  const state = composer();
  await submitDraftCreateRequest({
    attempt: { clientMessageId: "message-1" },
    draftId: "draft:owner-account-pick",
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
  expect(env.created).toHaveLength(1);
  return env.created[0] as { config: Record<string, unknown> };
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  latest = null;
  await page.viewport(1280, 900);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root!.render(
      <QueryClientProvider client={cache}>
        <NewThread />
      </QueryClientProvider>,
    );
  });
  // The start rule puts a new draft on the first account's own defaults.
  await expect.poll(() => latest?.composerState?.selectedProvider).toBe("claude-home");
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  vi.unstubAllGlobals();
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
  expect(request.config).toMatchObject({ provider: "gateway-studio", accountChosenByOwner: true });
  expect(request.config).not.toHaveProperty("profileId");
});
