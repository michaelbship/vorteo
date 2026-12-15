import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import {
  profileModels,
  withProfileModels,
  type ProfileLibrary,
} from "@getpaseo/protocol/agent-profile";
import { ProfileLibrarySection } from "./profile-library-section";

// S9: the real Profiles editor and its real "Edit details" page against a fake coordinator that stores the shared list with a
// revision, as the owner route does. Synthetic profiles and providers, no network.
const fake = vi.hoisted(() => ({
  library: null as unknown,
  revision: 1,
  saves: 0,
  listeners: new Set<() => void>(),
}));

// Every name the app imports from expo-router: a stand-in that lacks a name some loaded module
// imports fails the whole file before any test runs.
vi.mock("expo-router", () => {
  const navigate = { push: vi.fn(), replace: vi.fn(), back: vi.fn(), navigate: vi.fn() };
  return {
    router: navigate,
    useRouter: () => navigate,
    usePathname: () => "/settings/profiles",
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
// A stand-in Switch, as the other browser tests that render one use: the test stub's
// withUnistyles drops its theme-to-props mapping, so the real Switch's animated track gets no
// colours and throws. See loose end test-stub-withunistyles-drops-mapping. No switch is under test.
vi.mock("@/components/ui/switch", () => ({ Switch: () => null }));
// The real toast module imports ToastAndroid, which React Native for web lacks.
vi.mock("@/contexts/toast-context", () => ({
  ToastProvider: ({ children }: { children?: unknown }) => children,
  ToastApiProvider: ({ children }: { children?: unknown }) => children,
  useToast: () => ({ show: () => {}, error: () => {} }),
}));
// S9 drives the real "Edit details" page, so the per-profile page is not mocked here.
vi.mock("../settings/agent-profiles-section", () => ({ AgentProfilesSection: () => null }));
vi.mock("@/execution-installation/owner-access", () => ({
  useOwnerAccess: () => ({ status: "unlocked" }),
}));
// One stable result too: the profile form's catalog effect also depends on this config.
vi.mock("@/hooks/use-daemon-config", () => {
  const result = {
    config: {
      providers: {
        "claude-work": { extends: "claude", label: "Work" },
        "claude-home": { extends: "claude", label: "Home" },
        "gateway-account-studio": { extends: "claude", label: "Studio", gateway: { id: "studio" } },
      },
    },
    isLoading: false,
    patchConfig: vi.fn(),
  };
  return { useDaemonConfig: () => result };
});
// One stable result, as the real query returns: a fresh entries array on every call makes the
// profile form's catalog effect run on every render until React stops it.
vi.mock("@/hooks/use-providers-snapshot", () => {
  const snapshot = {
    entries: [
      {
        provider: "claude",
        status: "ready",
        enabled: true,
        label: "Claude",
        models: [{ provider: "claude", id: "fable-5.2", label: "Fable 5.2" }],
        modes: [{ id: "bypassPermissions", label: "full access" }],
      },
      {
        provider: "codex",
        status: "ready",
        enabled: true,
        label: "Codex",
        models: [{ provider: "codex", id: "astra", label: "Astra" }],
        modes: [{ id: "full-access", label: "full access" }],
      },
      { provider: "antigravity", status: "unavailable", enabled: true, label: "Antigravity" },
      {
        provider: "claude-work",
        status: "ready",
        enabled: true,
        label: "Work",
        models: [{ provider: "claude-work", id: "fable-5.2", label: "Fable 5.2" }],
      },
      {
        provider: "claude-home",
        status: "ready",
        enabled: true,
        label: "Home",
        models: [{ provider: "claude-home", id: "fable-5.2", label: "Fable 5.2" }],
      },
      {
        provider: "gateway-account-studio",
        status: "ready",
        enabled: true,
        label: "Studio",
        models: [{ provider: "gateway-account-studio", id: "fable-5.2", label: "Fable 5.2" }],
      },
    ],
    isLoading: false,
  };
  return { useProvidersSnapshot: () => snapshot };
});
vi.mock("@/execution-installation/profile-library", async () => {
  const { useSyncExternalStore } = await import("react");
  class ProfileLibraryChanged extends Error {
    constructor() {
      super("Profiles changed elsewhere. Your edit is kept; save again to apply it on top.");
    }
  }
  class ProfileLibraryRefused extends Error {
    constructor(
      message: string,
      readonly profileId: string | undefined,
    ) {
      super(message);
    }
  }
  const subscribe = (listener: () => void) => {
    fake.listeners.add(listener);
    return () => fake.listeners.delete(listener);
  };
  const read = () => fake.library;
  return {
    PROFILE_LIBRARY_HEADER: "X-Vorteo-Profile-Library",
    ProfileLibraryChanged,
    ProfileLibraryRefused,
    useProfileLibrary: () => {
      const library = useSyncExternalStore(subscribe, read, read) as ProfileLibrary;
      return {
        library,
        revision: fake.revision,
        save: async (revision: number, next: ProfileLibrary) => {
          if (revision !== fake.revision) throw new ProfileLibraryChanged();
          fake.revision += 1;
          fake.saves += 1;
          fake.library = next;
          for (const listener of fake.listeners) listener();
        },
      };
    },
  };
});

const CAPTURES = ".vitest-screenshots/profiles-editor-details";

function seed(): ProfileLibrary {
  return {
    version: 2,
    profiles: [
      withProfileModels(
        {
          id: "shared-profile/claude/planner",
          name: "Planner",
          provider: "claude",
          notes: "vague problems, design, research",
        },
        [
          {
            provider: "claude",
            model: "fable-5.2",
            modeId: "bypassPermissions",
            thinkingOptionId: "high",
          },
          { provider: "codex", model: "astra", modeId: "full-access", thinkingOptionId: "max" },
          { provider: "antigravity", model: "neon", thinkingOptionId: "extra-high" },
        ],
      ),
      withProfileModels(
        { id: "shared-profile/claude/deep-work", name: "Deep work", provider: "claude" },
        [
          {
            provider: "claude",
            model: "fable-5.2",
            modeId: "bypassPermissions",
            thinkingOptionId: "high",
          },
        ],
      ),
      // Its first entry inherits: a provider type only, no model, mode or reasoning of its own.
      withProfileModels(
        { id: "shared-profile/claude/inheritor", name: "Inheritor", provider: "claude" },
        [{ provider: "claude" }, { provider: "codex", model: "astra", modeId: "full-access" }],
      ),
      withProfileModels(
        { id: "shared-profile/codex/fast-worker", name: "Fast worker", provider: "codex" },
        [{ provider: "codex", model: "astra", modeId: "full-access", thinkingOptionId: "high" }],
      ),
    ],
    defaultProfileId: "shared-profile/claude/deep-work",
    aliases: {},
  };
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  vi.unstubAllGlobals();
});

async function mount(width: number, height: number) {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await page.viewport(width, height);
  // A real screen reports its width on the first render; here the viewport change arrives late,
  // so wait for it and announce it before mounting.
  await expect.poll(() => window.innerWidth).toBe(width);
  window.dispatchEvent(new Event("resize"));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root!.render(
      <QueryClientProvider client={cache}>
        <ProfileLibrarySection serverId="srv_demo" />
      </QueryClientProvider>,
    );
  });
}

function stored(): ProfileLibrary {
  return fake.library as ProfileLibrary;
}

const ACCOUNT_IDS = ["claude-work", "claude-home", "gateway-account-studio"];

/** Everything but the given wide fields, byte for byte, as JSON. */
function untouched(profile: ProfileLibrary["profiles"][number], ...changed: string[]) {
  const rest: Record<string, unknown> = { ...profile };
  for (const key of changed) delete rest[key];
  return JSON.stringify(rest, Object.keys(rest).sort());
}

async function openDetails() {
  await page.getByTestId("profile-library-details").getByRole("button").click();
  await expect.element(page.getByTestId("agent-profile-page")).toBeVisible();
}

async function saveDetailsThenProfile() {
  // The page opens in a sheet that is capped at 85% of its parent; this test page gives that
  // parent no height, so the sheet runs past the viewport and its Save cannot be scrolled to.
  // Press it as a keyboard user does: focus, then Enter. Loose end
  // test-page-sheet-no-parent-height; not a product fault as far as reading shows.
  const save = page.getByTestId("agent-profile-save-button");
  await expect.element(save).toBeEnabled();
  (save.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByTestId("agent-profile-page")).not.toBeInTheDocument();
  await page.getByTestId("profile-library-save").click();
  await expect.poll(() => fake.saves).toBe(1);
}

test("Edit details on a multi-model profile: a new name, and every model byte for byte as it was", async () => {
  fake.library = seed();
  fake.revision = 1;
  fake.saves = 0;
  await mount(1280, 900);
  const before = structuredClone(stored().profiles[0]!);
  await openDetails();
  const name = page.getByTestId("agent-profile-page").getByRole("textbox").first();
  await name.clear();
  await name.fill("Planner (renamed)");
  await page.screenshot({ path: `${CAPTURES}-1-multi-model.png` });
  await saveDetailsThenProfile();
  const after = stored().profiles.find((profile) => profile.id === before.id)!;
  expect(after.name).toBe("Planner (renamed)");
  expect(JSON.stringify(profileModels(after))).toBe(JSON.stringify(profileModels(before)));
  expect(JSON.stringify(after.models)).toBe(JSON.stringify(before.models));
  expect(untouched(after, "name")).toBe(untouched(before, "name"));
  for (const account of ACCOUNT_IDS) expect(JSON.stringify(after)).not.toContain(account);
  // The page says plainly that its model fields are not what it saves.
  await openDetails();
  await expect.element(page.getByTestId("profile-library-details-model-note")).toBeVisible();
});

test("Edit details on a profile whose first entry inherits: the entry stays inheriting", async () => {
  fake.library = seed();
  fake.revision = 1;
  fake.saves = 0;
  await mount(1280, 900);
  await page.getByTestId("profile-library-row-shared-profile/claude/inheritor").click();
  const before = structuredClone(
    stored().profiles.find((profile) => profile.id === "shared-profile/claude/inheritor")!,
  );
  expect(profileModels(before)[0]).toEqual({ provider: "claude" });
  await openDetails();
  const notes = page.getByTestId("agent-profile-notes-field").getByRole("textbox");
  await notes.fill("Quick questions about this repository");
  await page.screenshot({ path: `${CAPTURES}-2-inheriting.png` });
  await saveDetailsThenProfile();
  const after = stored().profiles.find((profile) => profile.id === before.id)!;
  expect(after.notes).toBe("Quick questions about this repository");
  // The page showed the first entry with the catalog's defaults filled in; none of them is saved.
  expect(profileModels(after)[0]).toEqual({ provider: "claude" });
  expect(JSON.stringify(after.models)).toBe(JSON.stringify(before.models));
  expect(untouched(after, "notes")).toBe(untouched(before, "notes"));
  for (const account of ACCOUNT_IDS) expect(JSON.stringify(after)).not.toContain(account);
});

test("Edit details changed and changed back writes nothing", async () => {
  fake.library = seed();
  fake.revision = 1;
  fake.saves = 0;
  await mount(1280, 900);
  const before = structuredClone(stored().profiles[0]!);
  await openDetails();
  const name = page.getByTestId("agent-profile-page").getByRole("textbox").first();
  await name.clear();
  await name.fill("Planner (renamed)");
  await name.clear();
  await name.fill("Planner");
  // Record what the page's own Save does now: hidden, disabled or enabled.
  const pageSave = page.getByTestId("agent-profile-save-button").query() as HTMLElement | null;
  let pageSaveState = "enabled";
  if (!pageSave) pageSaveState = "hidden";
  else if (pageSave.getAttribute("aria-disabled") === "true") pageSaveState = "disabled";
  console.log(`page Save after a change and back: ${pageSaveState}`);
  if (pageSaveState === "enabled") {
    pageSave!.focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByTestId("agent-profile-page")).not.toBeInTheDocument();
  }
  // Nothing to save on the profile either, and nothing was written.
  if (pageSaveState === "enabled") {
    await expect.element(page.getByTestId("profile-library-save")).toBeDisabled();
  }
  expect(fake.saves).toBe(0);
  expect(JSON.stringify(stored().profiles[0])).toBe(JSON.stringify(before));
});
