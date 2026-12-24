import { afterEach, describe, expect, it, vi } from "vitest";
import { quotaAccounts } from "./global-quota";
import { deriveProfileRouteSummary } from "./multi-limit";
import { quotaReading } from "./quota-reading";
import {
  isRingLimitLow,
  ringDetail,
  ringReading,
  ringReadingFromQuota,
  ringSpokenLabel,
  wholePercent,
} from "./ring-reading";
import type { ProviderUsageView } from "./types";

afterEach(() => {
  vi.useRealTimers();
});

const DAY = 86_400_000;

describe("ringReading", () => {
  it.each<[string, number | null, number | null, number | null, boolean]>([
    ["both have room and model is lower", 82, 9, 9, false],
    ["both have room and account is lower", 60, 85, 60, false],
    ["only model is used up -> shows account room", 82, 0, 82, false],
    ["account is used up -> shows 0 exhausted even if model has room", 0, 40, 0, true],
    ["both are used up", 0, 0, 0, true],
    ["model under 1% rounds up to 1", 80, 0.4, 1, false],
    ["account under 1% rounds up to 1", 0.4, 85, 1, false],
    ["account alone has room", 72, null, 72, false],
    ["account alone is out", 0, null, 0, true],
    ["model alone has room", null, 50, 50, false],
    ["model alone is out", null, 0, 0, true],
    ["neither limit is present", null, null, null, false],
  ])("computes middle value and exhausted state when %s", (_, account, model, value, exhausted) => {
    const result = ringReading(
      account === null ? null : { name: "Home", remaining: account },
      model === null ? null : { name: "Fable", remaining: model },
    );
    expect(result.value).toBe(value);
    expect(result.exhausted).toBe(exhausted);
  });

  it("clamps out-of-range readings and drops non-finite values", () => {
    expect(ringReading({ name: "Home", remaining: 140 }, null).value).toBe(100);
    expect(ringReading({ name: "Home", remaining: -15 }, null)).toMatchObject({
      value: 0,
      exhausted: true,
    });
    expect(ringReading({ name: "Home", remaining: Number.NaN }, null)).toMatchObject({
      account: null,
      value: null,
      exhausted: false,
    });
  });

  it("identifies warm low-warning range strictly between empty and 30%", () => {
    expect(isRingLimitLow({ name: "Home", remaining: 0 })).toBe(false);
    expect(isRingLimitLow({ name: "Home", remaining: 0.4 })).toBe(true);
    expect(isRingLimitLow({ name: "Home", remaining: 30 })).toBe(true);
    expect(isRingLimitLow({ name: "Home", remaining: 31 })).toBe(false);
    expect(wholePercent(0.2)).toBe(1);
    expect(wholePercent(0)).toBe(0);
  });

  it("formats detail tooltip lines and spoken labels with reset timing and staleness", () => {
    vi.useFakeTimers({ now: 0 });
    const resetsAt = new Date(2 * DAY + 3_600_000).toISOString();
    const ring = ringReading(
      { name: "Home", remaining: 82 },
      { name: "Fable", remaining: 0, resetsAt },
    );
    expect(ringDetail(ring, "Last known usage")).toEqual([
      "Left · Home 82% left",
      "Right · Fable used up · back in 2 days",
      "Last known usage",
    ]);
    expect(ringSpokenLabel(ring, "Last known usage")).toBe(
      ", account 82 percent left, Fable used up, back in 2 days, Last known usage",
    );
  });

  it("keeps the ring and route on the active Google allowance including shared windows", () => {
    const providerId = "antigravity-account-example";
    const resetsAt = new Date(86_400_000).toISOString();
    const shared = { id: "session", label: "Session", remainingPct: 80, resetsAt };
    const view: ProviderUsageView = {
      kind: "ready",
      isRefreshing: false,
      payload: {
        requestId: "usage",
        fetchedAt: new Date(0).toISOString(),
        providers: [
          {
            providerId,
            displayName: "Example",
            status: "available",
            planLabel: null,
            windows: [
              {
                id: "a",
                label: "Weekly",
                remainingPct: 0,
                resetsAt,
                antigravityModelGroup: "third_party",
              },
              {
                id: "b",
                label: "Weekly",
                remainingPct: 50,
                resetsAt,
                antigravityModelGroup: "gemini",
              },
              shared,
            ],
          },
        ],
      },
    };
    function read(model: string) {
      const ring = ringReadingFromQuota(quotaReading(view, providerId, 0, { model }));
      const route = deriveProfileRouteSummary({
        accounts: quotaAccounts(view, 0),
        currentProviderId: providerId,
        activeModelId: model,
        orderStatus: null,
        now: 0,
      });
      return [ring.value, route?.multiLimit?.kind, route?.quotaPaused];
    }
    expect(read("gemini-example")).toEqual([50, "quiet", false]);
    expect(read("claude-example")).toEqual([0, "out", true]);
    expect(read("unknown")).toEqual([0, "out", true]);
    shared.remainingPct = 40;
    expect(read("gemini-example")).toEqual([40, "dual", false]);
  });

  it("maps quotaReading cleanly without showing another model's limit as the account's", () => {
    const view: ProviderUsageView = {
      kind: "ready",
      isRefreshing: false,
      payload: {
        requestId: "req-1",
        fetchedAt: new Date(0).toISOString(),
        providers: [
          {
            providerId: "claude-home",
            displayName: "Home",
            status: "available",
            planLabel: null,
            windows: [
              { id: "weekly", label: "Weekly", remainingPct: 68 },
              {
                id: "weekly_model_fable",
                label: "Weekly · Fable",
                remainingPct: 18,
                claudeModelFamily: "fable",
              },
            ],
          },
        ],
      },
    };
    const reading = quotaReading(view, "claude-home", 0, { model: "claude-fable-5-2" });
    const ring = ringReadingFromQuota(reading, "Home");
    expect(ring).toMatchObject({
      account: { name: "Home", remaining: 68 },
      model: { name: "Fable", remaining: 18 },
      value: 18,
      exhausted: false,
    });
  });
});
