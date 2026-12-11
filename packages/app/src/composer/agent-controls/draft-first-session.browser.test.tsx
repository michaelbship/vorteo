import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

// S8: a brand-new install with shared profiles present and nothing used yet. The first thread
// must open on the first account's own defaults (decision: option C), not on a profile.

const picker = vi.hoisted(() => ({
  applyProfile: vi.fn(),
  applyAccountDefaults: vi.fn(),
  setProvider: (_provider: string) => {},
  setProfile: (_id: string) => {},
}));

const PROFILES = vi.hoisted(() => [
  { id: "shared-profile/claude/fable-h", name: "Fable H", provider: "claude", isDefault: true },
  { id: "shared-profile/claude/planner", name: "Planner", provider: "claude" },
]);

vi.mock("@/agent-profiles", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/agent-profiles")>();
  return {
    ...actual,
    useAgentProfileEditor: () => ({ open: false, close: () => {}, editor: null }),
    useAgentProfilePicker: () => ({
      projectPath: null,
      rows: PROFILES.map((profile) => ({
        id: profile.id,
        name: profile.name,
        provider: profile.provider,
        modelId: "fable-5.2",
        icon: "",
        color: "",
        summary: profile.name,
      })),
      isApplying: false,
      isRefreshingStatus: false,
      refreshStatus: () => {},
      applyProfile: (id: string, choices: unknown) => {
        picker.applyProfile(id, choices);
        picker.setProfile(id);
      },
      applyAccountDefaults: (provider: string, options?: unknown) => {
        picker.applyAccountDefaults(provider, options);
        picker.setProvider(provider);
      },
    }),
  };
});
vi.mock("@/agent-profiles/preset-controls", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/agent-profiles/preset-controls")>();
  return { ...actual, PresetControls: () => null };
});
vi.mock("@/agent-profiles/internal/use-agent-profiles", () => ({
  useAgentProfiles: () => ({ supportsLaunch: true, profiles: PROFILES, isSupported: true }),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: { providers: { "claude-home": { extends: "claude", label: "Home" } } },
  }),
}));
vi.mock("@/hooks/use-settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-settings")>()),
  useAppSettings: () => ({
    settings: { workspaceDefaults: { account: null, profilesByAccount: {} } },
    isLoading: false,
  }),
}));
vi.mock("@/provider-usage/use-account-order", () => ({
  useAccountOrderStatus: () => ({ supported: false, status: null, error: null }),
}));
vi.mock("@/create-agent-preferences/last-used-profile", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/create-agent-preferences/last-used-profile")>();
  return { ...actual, useLastUsedProfile: () => ({ lastUsed: { version: 1 }, isLoading: false }) };
});
vi.mock("@/hooks/use-form-preferences", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-form-preferences")>();
  return { ...actual, useFormPreferences: () => ({ preferences: {} }) };
});
vi.mock("@/hooks/use-providers-snapshot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-providers-snapshot")>()),
  useProvidersSnapshot: () => ({ entries: [], isLoading: false }),
}));
// The real toast module imports ToastAndroid, which React Native for web lacks; every name the
// app imports from it is supplied here instead.
vi.mock("@/contexts/toast-context", () => ({
  ToastProvider: ({ children }: { children?: unknown }) => children,
  ToastApiProvider: ({ children }: { children?: unknown }) => children,
  useToast: () => ({ show: () => {}, error: () => {} }),
}));
// Every name the app imports from expo-router. In the browser project a stand-in that lacks a name
// some loaded module imports fails the whole file before any test runs; the other stand-ins here
// either spread the real module or already supply every name the app imports from them.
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

// The shared lucide stub lacks icons some loaded modules import (agent-controls/icons.ts asks for
// ShieldEllipsis); a missing name fails the whole file, so the icons the app imports beyond the
// stub are added here as empty icons.
vi.mock("lucide-react-native", async (importOriginal) => {
  const icon = () => null;
  const extra = Object.fromEntries(
    [
      "AlertCircle",
      "AlignJustify",
      "ArrowRightToLine",
      "Ban",
      "Camera",
      "Captions",
      "ChevronsRight",
      "CircleDashed",
      "CopyPlus",
      "CopyX",
      "CornerDownRight",
      "CornerUpLeft",
      "Diff",
      "EllipsisVertical",
      "FileDiff",
      "FilePlus",
      "FileWarning",
      "Focus",
      "FolderCheck",
      "FolderGit2",
      "FolderInput",
      "FolderMinus",
      "HardDrive",
      "Hash",
      "House",
      "Keyboard",
      "KeyboardOff",
      "Languages",
      "ListChecks",
      "ListChevronsDownUp",
      "ListChevronsUpDown",
      "Maximize",
      "MessageCircle",
      "MessageSquareCode",
      "MicVocal",
      "Minimize",
      "Move",
      "Network",
      "OctagonPause",
      "PanelRight",
      "PanelRightOpen",
      "Pause",
      "Pilcrow",
      "Send",
      "ShieldEllipsis",
      "ShieldPlus",
      "SquareDot",
      "SquareMinus",
      "SquarePlus",
      "Summary",
      "Tablet",
      "TriangleAlertIcon",
      "Type",
      "WrapText",
    ].map((name) => [name, icon]),
  );
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    ...extra,
    LucideProvider: ({ children }: { children?: unknown }) => children,
  };
});

import { DraftAgentControls } from "./index";

function Draft() {
  const [provider, setProvider] = useState<string | null>(null);
  const [profileId, setProfileId] = useState<string | undefined>();
  picker.setProvider = setProvider;
  picker.setProfile = setProfileId;
  const props = {
    selectedProfileId: profileId,
    providerDefinitions: [],
    selectedProvider: provider,
    modeOptions: [],
    selectedMode: "",
    onSelectMode: () => {},
    models: [],
    selectedModel: "",
    onSelectModel: () => {},
    isModelLoading: false,
    modelSelectorProviders: [{ id: "claude-home", label: "Home" }],
    isAllModelsLoading: false,
    onSelectProviderAndModel: () => {},
    thinkingOptions: [],
    selectedThinkingOptionId: "",
    onSelectThinkingOption: () => {},
    onApplyAgentProfile: () => {},
    features: [],
    onSetFeature: () => {},
    modelSelectorServerId: "srv-1",
    isCompactLayout: false,
  };
  return (
    <DraftAgentControls
      {...(props as unknown as React.ComponentProps<typeof DraftAgentControls>)}
    />
  );
}

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  picker.applyProfile.mockClear();
  picker.applyAccountDefaults.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("opens the first thread on the first account's defaults, not on a profile", async () => {
  await act(async () => {
    root.render(<Draft />);
  });
  // Let the start effects settle over a few renders.
  await expect.poll(() => picker.applyAccountDefaults.mock.calls.length).toBeGreaterThan(0);
  for (let pass = 0; pass < 5; pass += 1) await act(async () => {});
  expect(picker.applyAccountDefaults).toHaveBeenCalledWith("claude-home", undefined);
  expect(picker.applyProfile).not.toHaveBeenCalled();
  await page.screenshot({ path: ".vitest-screenshots/draft-first-session.png" });
});
