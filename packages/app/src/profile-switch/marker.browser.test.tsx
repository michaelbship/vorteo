import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { useSessionStore } from "@/stores/session-store";
import type { ProfileSwitchItem } from "@/types/stream";
import { ProfileSwitchMarker } from "./marker";

// Account labels come from the host's provider catalog; supply it as a fixture.
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: [
      { provider: "claude-account-1", label: "Claude 1", enabled: true, status: "ready" },
      { provider: "codex-account-2", label: "Codex 2", enabled: true, status: "ready" },
    ],
  }),
}));

let root: Root;
let container: HTMLDivElement;
const item: ProfileSwitchItem = {
  kind: "profile_switch",
  id: "profile_switch_switch-1",
  switchId: "switch-1",
  reason: "quota",
  from: { provider: "claude-account-1", model: "claude-opus-4-7", profileName: "Deep work" },
  to: { provider: "codex-account-2", model: "gpt-5.5", profileName: "Fast fixes" },
  carriedContextChars: 12345,
  timestamp: new Date("2026-10-22T12:00:00Z"),
};
const uncataloguedItem: ProfileSwitchItem = {
  ...item,
  reason: "manual",
  from: { provider: "claude" },
  to: { provider: "codex", model: null },
};

const carried: ProfileSwitchItem = { ...item, reason: "manual", nativeSession: true };

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
  container = document.createElement("div");
  container.style.maxWidth = "720px";
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

test("names both accounts and explains the carried context", async () => {
  act(() => root.render(<ProfileSwitchMarker item={item} serverId="server-1" />));
  const caption = "Switched from Claude 1 · claude-opus-4-7 to Codex 2 · gpt-5.5 after quota limit";
  expect(container.querySelector('[data-testid="profile-switch-detail"]')).toBeNull();
  await page.getByRole("button", { name: caption, exact: true }).click();
  const detail = container.querySelector('[data-testid="profile-switch-detail"]');
  expect(detail?.textContent).toContain("Previous profile: Deep work");
  expect(detail?.textContent).toContain("New profile: Fast fixes");
  expect(detail?.textContent).toContain(
    `Carried ${(12345).toLocaleString()} characters of recent conversation as context.`,
  );
});

test("falls back to provider ids for accounts the catalog does not list", async () => {
  act(() => root.render(<ProfileSwitchMarker item={uncataloguedItem} serverId="server-1" />));
  await expect
    .element(page.getByRole("button", { name: "Switched from claude to codex", exact: true }))
    .toBeVisible();
});

test("a carried switch offers recorded context only while the host reports a failed turn on it", async () => {
  const switchAgentProfile = vi.fn(async () => undefined);
  const previous = useSessionStore.getState().sessions;
  const seed = (failedCarrySwitchId?: string) => {
    const agent = {
      provider: "codex-account-2",
      model: "gpt-5.5",
      profile: { id: "fast-fixes", name: "Fast fixes" },
      failedCarrySwitchId,
    };
    // Only the fields the offer reads; the rest of a session is irrelevant here.
    const session = {
      agents: new Map([["agent-1", agent]]),
      client: { switchAgentProfile, supportsAgentProfileNodeAccess: () => true },
    };
    act(() =>
      useSessionStore.setState({
        sessions: { ...previous, "server-1": session } as unknown as typeof previous,
      }),
    );
  };
  try {
    seed();
    act(() =>
      root.render(<ProfileSwitchMarker item={carried} serverId="server-1" agentId="agent-1" />),
    );
    const offer = () => container.querySelector('[data-testid="continue-with-recorded-context"]');
    expect(offer()).toBeNull();
    // Another switch's failure is not this marker's.
    seed("switch-0");
    expect(offer()).toBeNull();
    seed("switch-1");
    await page.getByTestId("continue-with-recorded-context").click();
    await vi.waitFor(() =>
      expect(switchAgentProfile.mock.calls).toEqual([
        [
          "agent-1",
          {
            provider: "codex-account-2",
            profileId: "fast-fixes",
            model: "gpt-5.5",
            thinkingOptionId: undefined,
            recordedContext: true,
            expectedSwitchId: "switch-1",
          },
        ],
      ]),
    );
  } finally {
    act(() => useSessionStore.setState({ sessions: previous }));
  }
});

test("recorded-context recovery checks a restricted profile before sending to an older Host", async () => {
  const switchAgentProfile = vi.fn(async () => undefined);
  const getDaemonConfig = vi.fn(async () => ({
    config: {
      agentProfiles: [
        {
          id: "fast-fixes",
          name: "Fast fixes",
          provider: "codex-account-2",
          nodeAccess: { mode: "none" },
        },
      ],
    },
  }));
  const previous = useSessionStore.getState().sessions;
  const session = {
    agents: new Map([
      [
        "agent-1",
        {
          provider: "codex-account-2",
          model: "gpt-5.5",
          profile: { id: "fast-fixes", name: "Fast fixes" },
          failedCarrySwitchId: "switch-1",
        },
      ],
    ]),
    client: { switchAgentProfile, getDaemonConfig, supportsAgentProfileNodeAccess: () => false },
  };
  try {
    act(() =>
      useSessionStore.setState({
        sessions: { ...previous, "server-1": session } as unknown as typeof previous,
      }),
    );
    act(() =>
      root.render(<ProfileSwitchMarker item={carried} serverId="server-1" agentId="agent-1" />),
    );
    await page.getByTestId("continue-with-recorded-context").click();
    expect(switchAgentProfile).not.toHaveBeenCalled();
    expect(getDaemonConfig).toHaveBeenCalledOnce();
  } finally {
    act(() => useSessionStore.setState({ sessions: previous }));
  }
});

// History lookups: a thread that never left its vendor says nothing about other providers; the
// switch before which history stays out says so; only the latest switch can turn lookups off.
test.each([
  {
    case: "same vendor only, on the latest switch",
    lookup: { switchId: "switch-1", scope: "all" },
    shows: { note: false, turnOff: false },
  },
  {
    case: "an allowed move to another vendor, on the latest switch",
    lookup: { switchId: "switch-1", scope: "all", crossedVendor: true },
    shows: { note: true, turnOff: true },
  },
  {
    case: "history withheld before this switch, a later switch being the latest",
    lookup: {
      switchId: "switch-2",
      scope: "this-provider",
      crossedVendor: true,
      boundarySwitchId: "switch-1",
      withheldReason: "unrecorded",
    },
    shows: { note: true, turnOff: false },
  },
  {
    case: "history withheld before an earlier switch, on the latest switch",
    lookup: {
      switchId: "switch-1",
      scope: "this-provider",
      crossedVendor: true,
      boundarySwitchId: "switch-0",
      withheldReason: "owner-declined",
    },
    shows: { note: true, turnOff: true },
  },
  {
    case: "turned off, on an earlier switch",
    lookup: { switchId: "switch-2", scope: "off", crossedVendor: true },
    shows: { note: false, turnOff: false },
  },
])("history lookup note: $case", ({ lookup, shows }) => {
  const previous = useSessionStore.getState().sessions;
  const session = {
    agents: new Map([["agent-1", { provider: item.to.provider, historyLookup: lookup }]]),
  };
  try {
    act(() =>
      useSessionStore.setState({
        sessions: { ...previous, "server-1": session } as unknown as typeof previous,
      }),
    );
    act(() =>
      root.render(<ProfileSwitchMarker item={item} serverId="server-1" agentId="agent-1" />),
    );
    const present = (testId: string) =>
      container.querySelector(`[data-testid="${testId}"]`) !== null;
    expect(present("history-lookup-control")).toBe(shows.note);
    expect(present("history-lookup-turn-off")).toBe(shows.turnOff);
  } finally {
    act(() => useSessionStore.setState({ sessions: previous }));
  }
});
