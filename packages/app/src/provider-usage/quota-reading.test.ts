import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PROVIDER_USAGE_DISPLAY_STALE_MS,
  quotaReading,
  limitingWindow,
  nextReset,
  resetDescription,
  withModelNote,
} from "./quota-reading";
import { retainLastKnownUsage } from "./usage-cache";
import { providerUsageView } from "./usage-view";
import { selectedPresetPresentation } from "../agent-profiles/selected-preset-presentation";
import type { ProviderUsageListPayload, ProviderUsageView } from "./types";

const payload: ProviderUsageListPayload = {
  requestId: "test",
  fetchedAt: new Date(0).toISOString(),
  providers: [
    {
      providerId: "secondary",
      displayName: "Secondary",
      status: "available",
      planLabel: null,
      windows: [
        { id: "weekly", label: "Weekly", remainingPct: 82 },
        { id: "code_review", label: "Code review", remainingPct: 0 },
      ],
    },
  ],
};
const view: ProviderUsageView = { kind: "ready", payload, isRefreshing: false };

it.each([0, 300_001, 86_400_000])("keeps ring and menu aligned at age %s", (now) => {
  const row = quotaReading(view, "secondary", now);
  const ring = selectedPresetPresentation({
    view,
    now,
    selectedProfileId: "preset",
    definitions: [{ id: "preset", name: "Secondary", provider: "secondary" }],
  });
  expect(row.remaining).toBe(82);
  expect(ring.remaining).toBe(row.remaining);
  expect(ring.statusLabel).toBe(row.statusLabel);
  expect(ring.showRing).toBe(true);
});
it("labels cached data when disconnected", () => {
  expect(quotaReading({ ...view, refreshError: "Disconnected" }, "secondary", 1).statusLabel).toBe(
    "Last known usage; refresh unavailable",
  );
});
it("retains the account timestamp across failed refreshes and recovers", () => {
  const previous = retainLastKnownUsage(payload, undefined);
  const next = {
    ...payload,
    fetchedAt: new Date(600_000).toISOString(),
    providers: payload.providers.map((p) => ({ ...p, status: "error" as const, windows: [] })),
  };
  const failed = retainLastKnownUsage(next, previous);
  expect(failed.providers[0].fetchedAt).toBe(payload.fetchedAt);
  expect(quotaReading({ ...view, payload: failed }, "secondary", 600_000).remaining).toBe(82);
  const recovered = retainLastKnownUsage({ ...payload, fetchedAt: next.fetchedAt }, failed);
  expect(recovered.providers[0].refreshError).toBeUndefined();
  expect(recovered.providers[0].fetchedAt).toBe(next.fetchedAt);
  expect(retainLastKnownUsage({ ...next, providers: [] }, failed).providers).toEqual([]);
});
it("does not invent readings or transfer them between accounts", () => {
  expect(quotaReading(view, "primary", 0).remaining).toBeNull();
  expect(quotaReading({ kind: "loading" }, "secondary", 0).statusLabel).toBe("Loading usage");
  expect(
    limitingWindow({
      ...payload.providers[0],
      windows: [{ id: "weekly", label: "Weekly", remainingPct: NaN }],
    }),
  ).toBeNull();
});
it.each([0, 100])("preserves valid boundary value %s", (remainingPct) => {
  expect(
    limitingWindow({
      ...payload.providers[0],
      windows: [{ id: "weekly", label: "Weekly", remainingPct }],
    })?.remainingPct,
  ).toBe(remainingPct);
});

it("keeps cached readings through disconnect and refresh errors, then clears the warning", () => {
  const input = {
    hasHost: true,
    connected: true,
    supported: true,
    data: payload,
    fetching: false,
    error: undefined,
  };
  const offline = providerUsageView({ ...input, connected: false });
  expect(quotaReading(offline, "secondary", 1).remaining).toBe(82);
  expect(quotaReading(offline, "secondary", 1).statusLabel).toBe(
    "Last known usage; refresh unavailable",
  );
  const failed = providerUsageView({ ...input, error: new Error("Timeout") });
  expect(quotaReading(failed, "secondary", 1).remaining).toBe(82);
  expect(quotaReading(providerUsageView(input), "secondary", 1).statusLabel).toBeNull();
  expect(providerUsageView({ ...input, data: undefined }).kind).toBe("loading");
  expect(providerUsageView({ ...input, data: undefined, connected: false }).kind).toBe("error");
  expect(
    providerUsageView({
      ...input,
      data: undefined,
      error: new Error("Transport closed (code 1006)"),
    }),
  ).toEqual({
    kind: "error",
    message: "Lost connection to the host. Try again once it reconnects.",
  });
});

it("shows prepaid credits when either coding allowance is exhausted", () => {
  const prepaidView: ProviderUsageView = {
    ...view,
    payload: {
      ...payload,
      providers: [
        {
          ...payload.providers[0],
          windows: [
            { id: "session", label: "5-hour", remainingPct: 0 },
            { id: "weekly", label: "Weekly", remainingPct: 40 },
          ],
          balances: [{ id: "credits", label: "Credits", remaining: 12500, unit: "credits" }],
        },
      ],
    },
  };
  expect(quotaReading(prepaidView, "secondary", 1).prepaidLabel).toBe("12,500 credits left");
  expect(quotaReading(prepaidView, "secondary", 1).remaining).toBe(0);
});

it.each([
  { remainingPct: 1, balance: 12500, expected: null },
  { remainingPct: 0, balance: 0, expected: null },
  { remainingPct: 0, balance: NaN, expected: null },
  { remainingPct: 0, balance: 12.5, expected: "12.5 credits left" },
])(
  "uses actual exhaustion and a positive known balance: $remainingPct / $balance",
  ({ remainingPct, balance, expected }) => {
    const prepaidView: ProviderUsageView = {
      ...view,
      payload: {
        ...payload,
        providers: [
          {
            ...payload.providers[0],
            windows: [{ id: "weekly", label: "Weekly", remainingPct }],
            balances: [{ id: "credits", label: "Credits", remaining: balance, unit: "credits" }],
          },
        ],
      },
    };
    expect(quotaReading(prepaidView, "secondary", 1).prepaidLabel).toBe(expected);
  },
);

it("does not treat exhausted code review or another account as prepaid", () => {
  const prepaidView: ProviderUsageView = {
    ...view,
    payload: {
      ...payload,
      providers: [
        {
          ...payload.providers[0],
          balances: [{ id: "credits", label: "Credits", remaining: 12500, unit: "credits" }],
        },
      ],
    },
  };
  expect(quotaReading(prepaidView, "secondary", 1).prepaidLabel).toBeNull();
  expect(quotaReading(prepaidView, "missing", 1).prepaidLabel).toBeNull();
});

it.each([
  { providerId: "codex", unit: "usd" as const, expected: "12,500 credits left" },
  { providerId: "codex-account-example", unit: "usd" as const, expected: "12,500 credits left" },
  { providerId: "other", unit: "usd" as const, expected: "$12500.00 credit left" },
  { providerId: "other", unit: "tokens" as const, expected: "12,500 tokens left" },
])(
  "preserves provider units and corrects older credit reports: $providerId / $unit",
  ({ providerId, unit, expected }) => {
    const prepaidView: ProviderUsageView = {
      ...view,
      payload: {
        ...payload,
        providers: [
          {
            ...payload.providers[0],
            providerId,
            windows: [{ id: "weekly", label: "Weekly", remainingPct: 0 }],
            balances: [{ id: "credits", label: "Credits", remaining: 12500, unit }],
          },
        ],
      },
    };
    expect(quotaReading(prepaidView, providerId, 1).prepaidLabel).toBe(expected);
    expect(quotaReading(prepaidView, providerId, 600_001).statusLabel).toBe("Last known usage");
  },
);

it("hides prepaid usage after authentication fails", () => {
  const disconnected: ProviderUsageView = {
    ...view,
    payload: {
      ...payload,
      providers: [
        {
          ...payload.providers[0],
          authRecovery: { instructions: "Sign in again." },
          windows: [{ id: "weekly", label: "Weekly", remainingPct: 0 }],
          balances: [{ id: "credits", label: "Credits", remaining: 12500, unit: "credits" }],
        },
      ],
    },
  };
  expect(quotaReading(disconnected, "secondary", 1).prepaidLabel).toBeNull();
});

afterEach(() => {
  vi.useRealTimers();
});

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function claudeUsage(windows: ProviderUsageListPayload["providers"][number]["windows"]) {
  return { ...payload.providers[0], providerId: "claude-two", windows };
}

it("prefers a window with a reset time when allowances tie", () => {
  vi.useFakeTimers({ now: 0 });
  const usage = claudeUsage([
    { id: "five_hour", label: "Session", remainingPct: 100, resetsAt: null },
    { id: "weekly", label: "Weekly", remainingPct: 100, resetsAt: new Date(6 * DAY).toISOString() },
    {
      id: "weekly_model_fable",
      label: "Weekly \u00b7 Fable",
      remainingPct: 100,
      resetsAt: new Date(3 * DAY).toISOString(),
    },
  ]);
  const window = limitingWindow(usage);
  expect(window?.id).toBe("weekly_model_fable");
  expect(resetDescription(usage, window!)).toBe("Weekly \u00b7 Fable resets in 3 days");
});

it("names the next known reset when the limiting window has none", () => {
  vi.useFakeTimers({ now: 0 });
  const usage = claudeUsage([
    { id: "five_hour", label: "Session", remainingPct: 40, resetsAt: null },
    { id: "weekly", label: "Weekly", remainingPct: 90, resetsAt: new Date(6 * DAY).toISOString() },
    {
      id: "code_review",
      label: "Code review",
      remainingPct: 10,
      resetsAt: new Date(HOUR).toISOString(),
    },
  ]);
  const window = limitingWindow(usage);
  expect(window?.id).toBe("five_hour");
  expect(nextReset(usage)).toEqual({
    window: usage.windows[1],
    resetsAt: usage.windows[1].resetsAt,
  });
  expect(resetDescription(usage, window!)).toBe("Weekly resets in 6 days");
});

it("labels an unstarted session instead of a missing reset time", () => {
  vi.useFakeTimers({ now: 0 });
  const unstarted = claudeUsage([{ id: "five_hour", label: "Session", remainingPct: 100 }]);
  expect(resetDescription(unstarted, limitingWindow(unstarted)!)).toBe("Session not started");
  const unknown = claudeUsage([{ id: "weekly", label: "Weekly", remainingPct: 70 }]);
  expect(resetDescription(unknown, limitingWindow(unknown)!)).toBe("Reset time unavailable");
  const started = claudeUsage([
    {
      id: "five_hour",
      label: "Session",
      remainingPct: 80,
      resetsAt: new Date(2 * HOUR).toISOString(),
    },
  ]);
  expect(resetDescription(started, limitingWindow(started)!)).toBe("Session resets in 2h");
});

it("keeps a healthy cached reading current until the display threshold passes", () => {
  expect(quotaReading(view, "secondary", 6 * 60 * 1000).statusLabel).toBeNull();
  expect(quotaReading(view, "secondary", PROVIDER_USAGE_DISPLAY_STALE_MS).statusLabel).toBeNull();
  expect(quotaReading(view, "secondary", PROVIDER_USAGE_DISPLAY_STALE_MS + 1).statusLabel).toBe(
    "Last known usage",
  );
  expect(
    quotaReading({ ...view, refreshError: "Timeout" }, "secondary", 6 * 60 * 1000).statusLabel,
  ).toBe("Last known usage; refresh unavailable");
});

it("shows a limit-message window as an ordinary reading and marks its source", () => {
  vi.useFakeTimers({ now: 0 });
  const setupToken = {
    ...payload.providers[0],
    providerId: "claude-setup",
    status: "unavailable" as const,
    windows: [],
    details: [
      { id: "claude-setup-token", label: "Subscription", value: "Setup-token connection." },
    ],
  };
  const observedUsage = {
    ...setupToken,
    status: "available" as const,
    windows: [
      {
        id: "weekly",
        label: "Weekly",
        remainingPct: 0,
        resetsAt: new Date(9 * HOUR).toISOString(),
      },
    ],
    details: [
      ...setupToken.details,
      { id: "claude-limit-observation", label: "Source", value: "From last limit message" },
    ],
  };
  const reading = (usage: typeof setupToken | typeof observedUsage) =>
    quotaReading({ ...view, payload: { ...payload, providers: [usage] } }, "claude-setup", 1);
  expect(reading(setupToken)).toMatchObject({ statusLabel: "Usage not provided", observed: false });
  const observed = reading(observedUsage);
  expect(observed).toMatchObject({ remaining: 0, statusLabel: null, observed: true });
  expect(resetDescription(observed.usage, observed.window!)).toBe("Weekly resets in 9h");
});

it("keeps a limit message for one Claude family to that family", () => {
  vi.useFakeTimers({ now: 0 });
  const fableStop = {
    ...payload.providers[0],
    providerId: "claude-setup",
    status: "available" as const,
    windows: [
      {
        id: "weekly",
        label: "Weekly",
        remainingPct: 0,
        resetsAt: new Date(9 * HOUR).toISOString(),
        claudeModelFamily: "fable" as const,
      },
    ],
    details: [
      { id: "claude-setup-token", label: "Subscription", value: "Setup-token connection." },
      { id: "claude-limit-observation", label: "Source", value: "From last limit message" },
    ],
  };
  const stopView: ProviderUsageView = {
    ...view,
    payload: { ...payload, providers: [fableStop] },
  };
  const account = quotaReading(stopView, "claude-setup", 1);
  expect(account).toMatchObject({ window: null, remaining: null, observed: true });
  expect(withModelNote(account, null)).toBe("Fable out · back in 9h");
  expect(quotaReading(stopView, "claude-setup", 1, { model: "claude-fable-5-2" })).toMatchObject({
    remaining: 0,
    observed: true,
  });
  expect(quotaReading(stopView, "claude-setup", 1, { model: "claude-opus-5-5" })).toMatchObject({
    window: null,
    remaining: null,
  });
});

describe("per-model Claude limits", () => {
  // Fable's own weekly limit is used up; the account's limits are not.
  const fableOut = claudeUsage([
    { id: "five_hour", label: "Session", remainingPct: 90, resetsAt: new Date(HOUR).toISOString() },
    { id: "weekly", label: "Weekly", remainingPct: 60, resetsAt: new Date(6 * DAY).toISOString() },
    {
      id: "weekly_model_fable",
      label: "Weekly · Fable",
      remainingPct: 0,
      resetsAt: new Date(3 * DAY).toISOString(),
      claudeModelFamily: "fable",
    },
    {
      id: "weekly_model_opus",
      label: "Weekly · Opus",
      remainingPct: 75,
      resetsAt: new Date(4 * DAY).toISOString(),
      claudeModelFamily: "opus",
    },
  ]);
  const fableView: ProviderUsageView = {
    kind: "ready",
    payload: { ...payload, providers: [fableOut] },
    isRefreshing: false,
  };

  it("uses only the selected family when there is no account-wide window", () => {
    const familyOnly = {
      ...fableOut,
      windows: [
        ...fableOut.windows.filter((window) => window.claudeModelFamily),
        {
          id: "weekly_model_fable_extra",
          label: "Fable (additional window)",
          remainingPct: 25,
          claudeModelFamily: "fable" as const,
        },
      ],
    };
    const familyOnlyView = {
      ...fableView,
      payload: { ...fableView.payload, providers: [familyOnly] },
    };
    expect(quotaReading(familyOnlyView, "claude-two", 0, { model: "opus" })).toMatchObject({
      remaining: 75,
      accountRemaining: null,
      modelLimit: { claudeModelFamily: "opus" },
      statusLabel: null,
    });
    expect(quotaReading(familyOnlyView, "claude-two", 0, { model: "fable" }).remaining).toBe(0);
    expect(quotaReading(familyOnlyView, "claude-two", 0, { model: "sonnet" })).toMatchObject({
      window: null,
      remaining: null,
      statusLabel: "Usage unavailable",
    });
    expect(
      quotaReading(familyOnlyView, "claude-two", 0, { model: "default" }).remaining,
    ).toBeNull();
    expect(quotaReading(familyOnlyView, "claude-two", 0).remaining).toBe(75);

    const exhausted = {
      ...familyOnly,
      windows: familyOnly.windows.map((window) => Object.assign({}, window, { remainingPct: 0 })),
    };
    const exhaustedView = {
      ...familyOnlyView,
      payload: { ...familyOnlyView.payload, providers: [exhausted] },
    };
    expect(quotaReading(exhaustedView, "claude-two", 0).remaining).toBe(0);
    const partial = {
      ...familyOnly,
      windows: familyOnly.windows
        .filter((window) => window.id !== "weekly_model_fable_extra")
        .map((window) =>
          window.claudeModelFamily === "opus"
            ? Object.assign({}, window, { remainingPct: null })
            : window,
        ),
    };
    const partialView = {
      ...familyOnlyView,
      payload: { ...familyOnlyView.payload, providers: [partial] },
    };
    expect(quotaReading(partialView, "claude-two", 0).remaining).toBeNull();
  });

  it("applies the tighter of the shared and selected family windows", () => {
    expect(quotaReading(fableView, "claude-two", 0)).toMatchObject({
      remaining: 60,
      modelLimits: [{ claudeModelFamily: "fable" }],
    });
    expect(quotaReading(fableView, "claude-two", 0, { model: "claude-opus-5-5" }).remaining).toBe(
      60,
    );
    expect(quotaReading(fableView, "claude-two", 0, { model: "claude-fable-5-2" })).toMatchObject({
      remaining: 0,
      accountRemaining: 60,
      modelLimit: { claudeModelFamily: "fable" },
    });
    expect(quotaReading(fableView, "claude-two", 0, { allModels: true }).remaining).toBe(0);
  });

  it("breaks ties by the earliest applicable reset", () => {
    const sharedReset = new Date(6 * DAY).toISOString();
    const opusReset = new Date(4 * DAY).toISOString();
    const usage = claudeUsage([
      { id: "weekly", label: "Weekly", remainingPct: 20, resetsAt: sharedReset },
      {
        id: "weekly_model_opus",
        label: "Weekly · Opus",
        remainingPct: 20,
        resetsAt: opusReset,
        claudeModelFamily: "opus",
      },
      {
        id: "weekly_model_fable",
        label: "Weekly · Fable",
        remainingPct: 0,
        resetsAt: new Date(DAY).toISOString(),
        claudeModelFamily: "fable",
      },
    ]);
    const tieView = { ...fableView, payload: { ...fableView.payload, providers: [usage] } };
    expect(quotaReading(tieView, "claude-two", 0, { model: "opus" }).window?.resetsAt).toBe(
      opusReset,
    );

    vi.useFakeTimers({ now: 0 });
    const withoutSharedReset = {
      ...usage,
      windows: usage.windows.map((window) =>
        window.id === "weekly" ? Object.assign({}, window, { resetsAt: null }) : window,
      ),
    };
    const shared = limitingWindow({
      ...withoutSharedReset,
      windows: withoutSharedReset.windows.filter((window) => !window.claudeModelFamily),
    });
    expect(shared).not.toBeNull();
    if (shared) {
      expect(resetDescription(withoutSharedReset, shared, "sonnet")).toBe("Reset time unavailable");
    }
  });
});
