// @vitest-environment jsdom
import type { UsageLimitHold } from "@getpaseo/protocol/usage-limit";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QuotaNotice, useLegacyQuotaRecovery } from "@/profile-switch/quota-notice";
import type { ProviderUsage } from "@/provider-usage/types";
import { SignedOutNotice } from "@/signed-out/notice";
import { UsageLimitNotice } from "./notice";
import { UsageLimitResumeSwitch } from "./account-switch";

vi.hoisted(async () => {
  globalThis.React = await import("react");
});

const state = vi.hoisted(() => ({
  supported: true,
  canSwitchProfile: true,
  connected: true,
  omitAgentMaps: false,
  hold: undefined as UsageLimitHold | undefined,
  accounts: [] as Array<{ provider: string; label: string }>,
  usage: [] as ProviderUsage[],
  autoResume: undefined as boolean | undefined,
  setResume: vi.fn(),
  patchConfig: vi.fn(),
  reportError: vi.fn(),
  requestProfilePicker: vi.fn(),
}));

vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (store: unknown) => unknown) =>
    selector({
      sessions: {
        host: {
          serverInfo: { features: { usageLimitResume: state.supported } },
          ...(state.omitAgentMaps
            ? {}
            : {
                agentDetails: new Map(),
                agents: new Map([
                  [
                    "agent",
                    { provider: "claude-work", usageLimitHold: state.hold, archivedAt: null },
                  ],
                ]),
              }),
        },
      },
    }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({ setAgentUsageLimitResume: state.setResume }),
  useHostRuntimeIsConnected: () => state.connected,
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) =>
    (feature === "usageLimitResume" && state.supported) ||
    (feature === "signedOutAccountHold" && state.supported) ||
    (feature === "agentProfileSwitch" && state.canSwitchProfile),
}));
vi.mock("@/profile-switch/picker-request", () => ({
  requestProfilePicker: state.requestProfilePicker,
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: { providers: { claude: { autoResumeAfterUsageLimit: state.autoResume } } },
    patchConfig: state.patchConfig,
  }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: state.accounts }),
}));
vi.mock("@/hooks/use-action-error", () => ({ useReportActionError: () => state.reportError }));
vi.mock("@/provider-usage/use-provider-usage", () => ({
  providerUsageQueryKey: (serverId: string) => ["providerUsage", serverId],
  useProviderUsage: () => ({ view: { kind: "ready", payload: { providers: state.usage } } }),
}));
vi.mock("@/provider-usage/reconnect-control", () => ({
  ProviderReconnectControl: (props: { name: string }) => (
    <button type="button" data-testid="signed-out-reconnect">
      {`Reconnect ${props.name}`}
    </button>
  ),
}));
vi.mock("@/components/ui/switch", async () => {
  const { useCallback } = await import("react");
  function Switch(props: {
    value: boolean;
    onValueChange: (value: boolean) => void;
    disabled?: boolean;
    testID?: string;
  }) {
    const { value, onValueChange } = props;
    const toggle = useCallback(() => onValueChange(!value), [value, onValueChange]);
    return (
      <button
        type="button"
        data-testid={props.testID}
        aria-checked={value}
        disabled={props.disabled}
        onClick={toggle}
      />
    );
  }
  return { Switch };
});

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  state.supported = true;
  state.canSwitchProfile = true;
  state.connected = true;
  state.omitAgentMaps = false;
  state.hold = { stoppedAt: "2026-10-22T17:00:00.000Z", attempts: 0 };
  state.autoResume = undefined;
  state.accounts = [];
  state.usage = [];
  vi.clearAllMocks();
  queryClient = new QueryClient();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render(node: React.ReactNode) {
  await act(async () =>
    root.render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>),
  );
}

function find(testID: string) {
  return container.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
}

it("offers both choices while the thread waits", async () => {
  state.setResume.mockResolvedValue(null);
  await render(<UsageLimitNotice serverId="host" agentId="agent" />);
  expect(find("usage-limit-notice")).not.toBeNull();
  expect(find("usage-limit-dont-resume")).not.toBeNull();
  await act(async () => find("usage-limit-resume-now")?.click());
  expect(state.setResume).toHaveBeenCalledWith("agent", "resume_now");
});

it("offers only Resume now once the owner opted out", async () => {
  state.hold = { stoppedAt: "2026-10-22T17:00:00.000Z", attempts: 0, optOut: true };
  await render(<UsageLimitNotice serverId="host" agentId="agent" />);
  expect(find("usage-limit-dont-resume")).toBeNull();
  expect(find("usage-limit-resume-now")).not.toBeNull();
});

it("reports a failed request as a toast", async () => {
  state.setResume.mockRejectedValue(new Error("Thread is not held"));
  await render(<UsageLimitNotice serverId="host" agentId="agent" />);
  await act(async () => find("usage-limit-dont-resume")?.click());
  expect(state.setResume).toHaveBeenCalledWith("agent", "dont_resume");
  expect(state.reportError).toHaveBeenCalled();
});

it("hides the notice for released holds and hosts without the feature", async () => {
  state.hold = {
    stoppedAt: "2026-10-22T17:00:00.000Z",
    attempts: 1,
    releasedAt: "2026-10-22T23:00:00.000Z",
  };
  await render(<UsageLimitNotice serverId="host" agentId="agent" />);
  expect(find("usage-limit-notice")).toBeNull();
  state.hold = { stoppedAt: "2026-10-22T17:00:00.000Z", attempts: 0 };
  state.supported = false;
  await render(<UsageLimitNotice serverId="host" agentId="agent" />);
  expect(find("usage-limit-notice")).toBeNull();
});

it("saves the account switch, which is on unless turned off", async () => {
  state.patchConfig.mockResolvedValue({ providers: {} });
  await render(
    <UsageLimitResumeSwitch serverId="host" providerId="claude" providerLabel="Claude" />,
  );
  const toggle = find("provider-auto-resume-switch-claude");
  expect(toggle?.getAttribute("aria-checked")).toBe("true");
  await act(async () => toggle?.click());
  expect(state.patchConfig).toHaveBeenCalledWith({
    providers: { claude: { autoResumeAfterUsageLimit: false } },
  });
});

it("hides the account switch on hosts without the feature", async () => {
  state.supported = false;
  await render(
    <UsageLimitResumeSwitch serverId="host" providerId="claude" providerLabel="Claude" />,
  );
  expect(find("provider-auto-resume-claude")).toBeNull();
});

it("offers Switch account when profile switching is supported and shows held queue count", async () => {
  await render(<UsageLimitNotice serverId="host" agentId="agent" queuedCount={2} />);
  expect(container.textContent).toContain("2 queued messages are held until then.");
  const switchButton = find("usage-limit-switch-account");
  expect(switchButton).not.toBeNull();
  await act(async () => switchButton?.click());
  expect(state.requestProfilePicker).toHaveBeenCalledWith({ serverId: "host", agentId: "agent" });

  state.canSwitchProfile = false;
  await render(<UsageLimitNotice serverId="host" agentId="agent" />);
  expect(find("usage-limit-switch-account")).toBeNull();

  state.omitAgentMaps = true;
  await render(<UsageLimitNotice serverId="host" agentId="agent" />);
  expect(container.textContent).toBe("");
});

it("names the thread's account on the card", async () => {
  state.accounts = [
    { provider: "claude", label: "Personal account" },
    { provider: "claude-work", label: "Work account" },
  ];
  await render(<UsageLimitNotice serverId="host" agentId="agent" />);
  expect(find("usage-limit-notice")?.textContent).toContain("Work account");
  expect(find("usage-limit-notice")?.textContent).not.toContain("Personal account");
});

const stoppedAt = new Date("2026-10-22T17:00:00.000Z");
const ONE_STOP = { count: 1, stopIds: ["stop-1"], firstAt: stoppedAt, lastAt: stoppedAt };
const REPEATED_STOPS = {
  count: 4,
  stopIds: ["stop-1", "stop-2", "stop-3", "stop-4"],
  firstAt: stoppedAt,
  lastAt: stoppedAt,
};

function QuotaSurfacesForHost() {
  const recover = useLegacyQuotaRecovery("host", "agent");
  return (
    <>
      <QuotaNotice hostId="stop-1" run={ONE_STOP} at={stoppedAt} onSwitchAccount={recover} />
      <UsageLimitNotice serverId="host" agentId="agent" />
    </>
  );
}

it("keeps account switching available on a host that cannot resume a quota hold", async () => {
  state.supported = false;
  await render(<QuotaSurfacesForHost />);
  expect(find("usage-limit-notice")).toBeNull();
  const switchAccount = find("quota-switch-account");
  expect(switchAccount).not.toBeNull();
  await act(async () => switchAccount?.click());
  expect(state.requestProfilePicker).toHaveBeenCalledWith({ serverId: "host", agentId: "agent" });
  expect(state.setResume).not.toHaveBeenCalled();

  state.supported = true;
  await render(<QuotaSurfacesForHost />);
  expect(find("quota-switch-account")).toBeNull();
  expect(find("usage-limit-switch-account")).not.toBeNull();
});

it.each([true, false])(
  "records a stop in the conversation as one plain line with no buttons (host can switch: %s)",
  async (canSwitch) => {
    state.canSwitchProfile = canSwitch;
    await render(<QuotaNotice hostId="stop-1" run={ONE_STOP} at={stoppedAt} />);
    expect(find("usage-limit-marker")).not.toBeNull();
    expect(container.querySelector("button, [role=button]")).toBeNull();
  },
);

it("opens a line for repeated stops without offering an account action", async () => {
  const onExpandedChange = vi.fn();
  await render(
    <QuotaNotice
      hostId="stop-1"
      run={REPEATED_STOPS}
      at={stoppedAt}
      onExpandedChange={onExpandedChange}
    />,
  );
  expect(container.querySelectorAll("button, [role=button]")).toHaveLength(1);
  expect(find("quota-switch-account")).toBeNull();
  await act(async () => find("usage-limit-marker-toggle")?.click());
  expect(onExpandedChange).toHaveBeenCalledWith("stop-1", true);
});

// One notice per spot: the sign-out explains the stalled thread, so it replaces the usage limit.
it("puts a signed-out account's reconnect notice in place of the usage limit notice", async () => {
  // A new element each time, so the second render reads the changed usage.
  const notice = () => (
    <SignedOutNotice serverId="host" agentId="agent" queuedCount={3}>
      <UsageLimitNotice serverId="host" agentId="agent" />
    </SignedOutNotice>
  );
  const reading: ProviderUsage = {
    providerId: "claude-work",
    displayName: "Claude Work",
    status: "available",
    planLabel: null,
    windows: [],
  };
  state.usage = [reading];
  await render(notice());
  expect(find("signed-out-notice")).toBeNull();
  expect(find("usage-limit-notice")).not.toBeNull();

  // One refused usage check asks for a sign-in before the host holds anything: no claim yet.
  const refused = { ...reading, authRecovery: { instructions: "Sign in again." } };
  state.usage = [refused];
  await render(notice());
  expect(find("signed-out-notice")).toBeNull();

  state.usage = [{ ...refused, signedOutSince: "2026-12-19T08:00:00.000Z" }];
  await render(notice());
  expect(find("usage-limit-notice")).toBeNull();
  expect(find("signed-out-reconnect")?.textContent).toBe("Reconnect Claude Work");
  expect(container.textContent).toContain("3 queued messages are held.");
  await act(async () => find("signed-out-switch-account")?.click());
  expect(state.requestProfilePicker).toHaveBeenCalledWith({ serverId: "host", agentId: "agent" });
});
