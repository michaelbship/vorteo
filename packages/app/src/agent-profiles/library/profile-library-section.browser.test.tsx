import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { Dimensions } from "react-native";
import {
  profileModels,
  withProfileModels,
  type ProfileLibrary,
} from "@getpaseo/protocol/agent-profile";
import { ProfileLibrarySection } from "./profile-library-section";

// The real Profiles editor against a fake coordinator that stores the shared list with a
// revision, as the owner route does. Synthetic profiles and providers, no network.
const fake = vi.hoisted(() => ({
  library: null as unknown,
  revision: 1,
  saves: 0,
  listeners: new Set<() => void>(),
}));

vi.mock("expo-router", () => ({
  router: { push: vi.fn(), replace: vi.fn(), back: vi.fn() },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/settings/profiles",
  useLocalSearchParams: () => ({}),
}));
// The reused per-profile page and the per-provider fallback are driven in
// profile-library-details.browser.test.tsx; this walkthrough opens neither, so plain stand-ins.
vi.mock("../settings/agent-profile-page", () => ({ AgentProfilePage: () => null }));
vi.mock("../settings/agent-profiles-section", () => ({ AgentProfilesSection: () => null }));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: {
      providers: {
        "claude-work": { extends: "claude", label: "Work" },
        "claude-home": { extends: "claude", label: "Home" },
        "gateway-account-studio": { extends: "claude", label: "Studio", gateway: { id: "studio" } },
      },
    },
    isLoading: false,
    patchConfig: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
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
  }),
}));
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
          // As the coordinator stores it: the default profile carries isDefault, no other does.
          fake.library = {
            ...next,
            profiles: next.profiles.map(({ isDefault: _flag, ...profile }) =>
              profile.id === next.defaultProfileId ? { ...profile, isDefault: true } : profile,
            ),
          };
          for (const listener of fake.listeners) listener();
          return { profileLibrary: fake.library };
        },
      };
    },
  };
});

const CAPTURES = ".vitest-screenshots/profiles-editor";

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
  // The section picks list-or-editor from this width on its first render; mount only once the
  // width it reads is the new one.
  await expect.poll(() => Dimensions.get("window").width).toBe(width);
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

test("wide: one list, a multi-model profile's models, save, default and a conflict", async () => {
  fake.library = seed();
  fake.revision = 1;
  fake.saves = 0;
  await mount(1280, 900);
  await expect.element(page.getByTestId("profile-library-editor")).toBeVisible();
  await expect.element(page.getByText("Multi-model profile")).toBeVisible();
  await page.screenshot({ path: `${CAPTURES}-1-wide-planner.png` });

  // Astra first, then save: the stored list changes and older readers' fields follow.
  await page.getByTestId("profile-model-1").getByRole("button", { name: "Move up" }).click();
  await page.screenshot({ path: `${CAPTURES}-2-reordered.png` });
  await page.getByTestId("profile-library-save").click();
  await expect.poll(() => fake.saves).toBe(1);
  const planner = stored().profiles[0]!;
  expect(profileModels(planner).map((entry) => entry.model)).toEqual([
    "astra",
    "fable-5.2",
    "neon",
  ]);
  expect(planner.model).toBe("astra");

  // Copy a model from another profile.
  await page.getByTestId("profile-library-add-model").click();
  await page.getByTestId("profile-library-add-copy:shared-profile/codex/fast-worker").click();
  await expect.element(page.getByTestId("profile-model-3")).toBeVisible();
  await page.screenshot({ path: `${CAPTURES}-3-copied-model.png` });

  // An older app saves in between and renames another profile. The owner's unsaved edit is
  // kept, and saving again applies it on top: both changes survive.
  await act(async () => {
    const current = stored();
    const profiles = [...current.profiles];
    const at = profiles.findIndex((profile) => profile.id === "shared-profile/codex/fast-worker");
    profiles[at] = { ...profiles[at]!, name: "Fast worker (renamed elsewhere)" };
    fake.library = { ...current, profiles };
    fake.revision += 1;
  });
  await page.getByTestId("profile-library-save").click();
  await expect
    .element(page.getByTestId("profile-library-message"))
    .toHaveTextContent(/changed elsewhere/i);
  expect(profileModels(stored().profiles[0]!)).toHaveLength(3);
  await expect.element(page.getByTestId("profile-model-3")).toBeVisible();
  await page.screenshot({ path: `${CAPTURES}-4-changed-elsewhere.png` });
  // The editor re-reads the list after a conflict; the newer list is a new object.
  await act(async () => {
    fake.library = { ...stored() };
    for (const listener of fake.listeners) listener();
  });
  await page.getByTestId("profile-library-save").click();
  await expect.poll(() => fake.saves).toBe(2);
  const merged = stored();
  expect(profileModels(merged.profiles[0]!).map((entry) => entry.model)).toEqual([
    "astra",
    "fable-5.2",
    "neon",
    "astra",
  ]);
  expect(merged.profiles.find((p) => p.id === "shared-profile/codex/fast-worker")?.name).toBe(
    "Fast worker (renamed elsewhere)",
  );

  await page.getByTestId("profile-library-make-default").click();
  await expect.poll(() => stored().defaultProfileId).toBe("shared-profile/claude/planner");
  await page.screenshot({ path: `${CAPTURES}-5-default.png` });
  // The coordinator marked the profile as the default; the open editor does not count that as a
  // change made elsewhere, and the next edit saves.
  expect(page.getByTestId("profile-library-load-latest").query()).toBeNull();
  await page.getByTestId("profile-model-1").getByRole("button", { name: "Move up" }).click();
  await page.getByTestId("profile-library-save").click();
  await expect.poll(() => fake.saves).toBe(4);
  expect(page.getByTestId("profile-library-message").query()).toBeNull();
});

test("phone: the list first, then one profile", async () => {
  fake.library = seed();
  fake.revision = 1;
  await mount(390, 844);
  await expect.element(page.getByTestId("profile-library-list")).toBeVisible();
  await page.screenshot({ path: `${CAPTURES}-6-phone-list.png` });
  await page.getByTestId("profile-library-row-shared-profile/claude/deep-work").click();
  await expect.element(page.getByTestId("profile-library-editor")).toBeVisible();
  await page.screenshot({ path: `${CAPTURES}-7-phone-profile.png` });
});

test("a new Claude model names the provider type, so the account order decides the account", async () => {
  fake.library = seed();
  fake.revision = 1;
  fake.saves = 0;
  await mount(1280, 900);
  await page.getByTestId("profile-library-row-shared-profile/codex/fast-worker").click();
  await page.getByTestId("profile-library-add-model").click();
  // One choice for every Claude account, and the gateway by its own name.
  await expect.element(page.getByTestId("profile-library-add-provider:claude")).toBeVisible();
  await expect
    .element(page.getByTestId("profile-library-add-provider:gateway-account-studio"))
    .toBeVisible();
  await expect
    .element(page.getByTestId("profile-library-add-provider:claude-work"))
    .not.toBeInTheDocument();
  await page.getByTestId("profile-library-add-provider:claude").click();
  await page.getByTestId("profile-library-save").click();
  await expect.poll(() => fake.saves).toBe(1);
  const worker = stored().profiles.find((p) => p.id === "shared-profile/codex/fast-worker")!;
  expect(profileModels(worker).at(-1)).toEqual({ provider: "claude" });
  await page.screenshot({ path: `${CAPTURES}-8-new-claude-model.png` });
});

// S5: two tabs edit the same profile. The second save must not overwrite the first.
const TAB_STYLE = { flex: 1 };
// At phone width each tab keeps the whole phone width, side by side, so a picture of one tab
// shows what the owner sees on a phone.
const PHONE_TAB_STYLE = { flex: "0 0 auto", width: 390 };
async function mountTwo(width: number, height: number) {
  const tabStyle = width <= 390 ? PHONE_TAB_STYLE : TAB_STYLE;
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await page.viewport(width, height);
  await expect.poll(() => window.innerWidth).toBe(width);
  window.dispatchEvent(new Event("resize"));
  // The section picks list-or-editor from this width on its first render; mount only once the
  // width it reads is the new one.
  await expect.poll(() => Dimensions.get("window").width).toBe(width);
  container = document.createElement("div");
  container.style.display = "flex";
  container.style.gap = "16px";
  document.body.appendChild(container);
  root = createRoot(container);
  const cache = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root!.render(
      <>
        <div style={tabStyle} data-testid="tab-a">
          <QueryClientProvider client={cache()}>
            <ProfileLibrarySection serverId="srv_demo" />
          </QueryClientProvider>
        </div>
        <div style={tabStyle} data-testid="tab-b">
          <QueryClientProvider client={cache()}>
            <ProfileLibrarySection serverId="srv_demo" />
          </QueryClientProvider>
        </div>
      </>,
    );
  });
}

async function sameProfileEditedTwice(label: string) {
  const tabA = page.getByTestId("tab-a");
  const tabB = page.getByTestId("tab-b");
  // Tab B moves Astra first on Planner and saves.
  await tabB.getByTestId("profile-model-1").getByRole("button", { name: "Move up" }).click();
  await tabB.getByTestId("profile-library-save").click();
  await expect.poll(() => fake.saves).toBe(1);
  const savedByB = structuredClone(stored().profiles[0]!);
  expect(profileModels(savedByB)[0]?.model).toBe("astra");
  // Tab A sees no edit of its own: nothing to save, but it knows Planner changed elsewhere.
  await expect.element(tabA.getByTestId("profile-library-save")).toBeDisabled();
  await expect.element(tabA.getByTestId("profile-library-load-latest")).toBeVisible();
  // Tab A edits its stale copy and tries to save: refused, nothing written.
  await tabA.getByTestId("profile-model-2").getByRole("button", { name: "Move up" }).click();
  await tabA.getByTestId("profile-library-save").click();
  await expect
    .element(tabA.getByTestId("profile-library-message"))
    .toHaveTextContent(/changed elsewhere since you opened it/i);
  expect(fake.saves).toBe(1);
  expect(stored().profiles[0]).toEqual(savedByB);
  // Wide: both tabs side by side. Phone: tab A alone, the refused editor as a phone shows it.
  const picture = { path: `${CAPTURES}-${label}-changed-elsewhere.png` };
  await (label.endsWith("phone") ? tabA.screenshot(picture) : page.screenshot(picture));
  // Tab A loads the latest version and makes its change again on top: both changes survive.
  await tabA.getByTestId("profile-library-load-latest").click();
  await expect.element(tabA.getByTestId("profile-library-save")).toBeDisabled();
  await tabA.getByTestId("profile-model-2").getByRole("button", { name: "Move up" }).click();
  await tabA.getByTestId("profile-library-save").click();
  await expect.poll(() => fake.saves).toBe(2);
  expect(profileModels(stored().profiles[0]!).map((entry) => entry.model)).toEqual([
    "astra",
    "neon",
    "fable-5.2",
  ]);
  // After its own save, tab A is clean again and does not call its own change "elsewhere".
  await expect.element(tabA.getByTestId("profile-library-save")).toBeDisabled();
  await expect.element(tabA.getByTestId("profile-library-load-latest")).not.toBeInTheDocument();
}

test("wide: two editors on the same profile; the second save does not overwrite the first", async () => {
  fake.library = seed();
  fake.revision = 1;
  fake.saves = 0;
  await mountTwo(1600, 900);
  await expect
    .element(page.getByTestId("tab-a").getByTestId("profile-library-editor"))
    .toBeVisible();
  await sameProfileEditedTwice("9-wide");
});

test("phone: two editors on the same profile; the second save does not overwrite the first", async () => {
  fake.library = seed();
  fake.revision = 1;
  fake.saves = 0;
  await mountTwo(390, 844);
  for (const tab of ["tab-a", "tab-b"]) {
    await page
      .getByTestId(tab)
      .getByTestId("profile-library-row-shared-profile/claude/planner")
      .click();
  }
  await sameProfileEditedTwice("10-phone");
});
