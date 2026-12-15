import { describe, expect, test } from "vitest";
import type { ProviderUsage } from "@getpaseo/protocol/messages";
import { mayGoPastPlan, paidModeReadable } from "./paid-usage.js";

const reading = (extra: Partial<ProviderUsage>) =>
  ({
    providerId: "x",
    providerLabel: "x",
    status: "available",
    windows: [],
    fetchedAt: "2026-12-11T20:00:00Z",
    ...extra,
  }) as ProviderUsage;

describe("paidModeReadable: only what Vorteo can read", () => {
  test.each([
    [
      "OpenAI credits 5",
      "codex",
      reading({ balances: [{ id: "credits", label: "", unit: "credits", remaining: 5 }] }),
      true,
    ],
    [
      "OpenAI credits 0",
      "codex",
      reading({ balances: [{ id: "credits", label: "", unit: "credits", remaining: 0 }] }),
      false,
    ],
    ["OpenAI no balance", "codex", reading({}), false],
    [
      "Claude extra usage on",
      "claude",
      reading({ details: [{ id: "extra_usage", label: "", value: "Enabled" }] }),
      true,
    ],
    [
      "Claude extra usage off",
      "claude",
      reading({ details: [{ id: "extra_usage", label: "", value: "Disabled" }] }),
      false,
    ],
    [
      "Grok monthly credits",
      "grok",
      reading({ balances: [{ id: "monthly_credits", label: "", unit: "credits", remaining: 9 }] }),
      false,
    ],
    ["Antigravity", "antigravity", reading({}), false],
    [
      "a failed reading with credits",
      "codex",
      reading({
        status: "error",
        balances: [{ id: "credits", label: "", unit: "credits", remaining: 5 }],
      }),
      false,
    ],
    ["no reading", "codex", undefined, false],
  ])("%s", (_label, providerType, usage, expected) => {
    expect(paidModeReadable(usage, providerType)).toBe(expected);
  });
});

describe("mayGoPastPlan", () => {
  const credits = reading({
    balances: [{ id: "credits", label: "", unit: "credits", remaining: 5 }],
  });
  const base = { providerId: "openai-1", providerType: "codex", gateway: false, reading: credits };
  test("the owner's own pick goes past the plan under Wait", () => {
    expect(
      mayGoPastPlan({ ...base, paidUsage: { mode: "wait", accounts: {} }, ownerPicked: true }),
    ).toBe(true);
    expect(
      mayGoPastPlan({ ...base, paidUsage: { mode: "wait", accounts: {} }, ownerPicked: false }),
    ).toBe(false);
  });
  test("a gateway never, even when the owner picked it", () => {
    expect(
      mayGoPastPlan({
        ...base,
        gateway: true,
        paidUsage: { mode: "keep-going", accounts: {} },
        ownerPicked: true,
      }),
    ).toBe(false);
  });
  test("no setting stored: OpenAI waits by default like Claude, unless picked by the owner or explicitly opted in", () => {
    expect(mayGoPastPlan({ ...base, paidUsage: undefined, ownerPicked: false })).toBe(false);
    expect(mayGoPastPlan({ ...base, paidUsage: undefined, ownerPicked: true })).toBe(true);
    expect(
      mayGoPastPlan({
        ...base,
        paidUsage: { mode: "per-account", accounts: {} },
        ownerPicked: false,
      }),
    ).toBe(false);
    expect(
      mayGoPastPlan({
        ...base,
        paidUsage: { mode: "per-account", accounts: { "openai-1": "use" } },
        ownerPicked: false,
      }),
    ).toBe(true);
  });
});
