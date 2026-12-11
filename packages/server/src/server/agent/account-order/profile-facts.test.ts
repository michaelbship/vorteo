import { describe, expect, it } from "vitest";
import {
  PROFILE_OTHER_PAYER_POLICY,
  claudeMeasuredSubscription,
  profileLaunchPayer,
  type OtherPayerPolicy,
} from "./profile-facts.js";

// The one decision: may a profile launch use this account without the owner picking it now.
const max = {
  providerId: "claude-work",
  displayName: "Work",
  status: "available",
  planLabel: "Max 20x",
  details: [{ id: "extra_usage", label: "Extra usage", value: "Disabled" }],
  windows: [],
  balances: [],
  error: null,
} as const;
const codex = (credits: number | null) => ({
  providerId: "codex-work",
  displayName: "Codex",
  status: "available",
  planLabel: "pro",
  details: [],
  windows: [],
  balances:
    credits === null
      ? []
      : [{ id: "credits", label: "Credits", remaining: credits, unit: "credits", tone: "ok" }],
  error: null,
});

type Row = [
  label: string,
  input: {
    providerType: string;
    gateway: boolean;
    pinned: boolean;
    reading: unknown;
    policy: OtherPayerPolicy;
  },
  expected: { automatic: boolean; pinnedByProfile: boolean },
];

const AUTO = { automatic: true, pinnedByProfile: false };
const MANUAL = { automatic: false, pinnedByProfile: false };
const PINNED = { automatic: false, pinnedByProfile: true };

const table: Row[] = [
  [
    "Claude measured subscription",
    { providerType: "claude", gateway: false, pinned: false, reading: max, policy: "quota-gate" },
    AUTO,
  ],
  [
    "Claude with extra usage on",
    {
      providerType: "claude",
      gateway: false,
      pinned: false,
      reading: { ...max, details: [{ id: "extra_usage", label: "x", value: "Enabled" }] },
      policy: "quota-gate",
    },
    MANUAL,
  ],
  [
    "Claude API key (no plan)",
    {
      providerType: "claude",
      gateway: false,
      pinned: false,
      reading: { ...max, planLabel: null },
      policy: "quota-gate",
    },
    MANUAL,
  ],
  [
    "Claude pinned is still the mover's rule",
    {
      providerType: "claude",
      gateway: false,
      pinned: true,
      reading: undefined,
      policy: "pinned-only",
    },
    MANUAL,
  ],
  [
    "gateway not named by the profile",
    {
      providerType: "claude",
      gateway: true,
      pinned: false,
      reading: undefined,
      policy: "quota-gate",
    },
    MANUAL,
  ],
  [
    "gateway named by the profile",
    {
      providerType: "claude",
      gateway: true,
      pinned: true,
      reading: undefined,
      policy: "quota-gate",
    },
    PINNED,
  ],
  [
    "Codex, quota-gate, credits",
    {
      providerType: "codex",
      gateway: false,
      pinned: false,
      reading: codex(50),
      policy: "quota-gate",
    },
    AUTO,
  ],
  [
    "Codex, no-credits, credits",
    {
      providerType: "codex",
      gateway: false,
      pinned: false,
      reading: codex(50),
      policy: "no-credits",
    },
    MANUAL,
  ],
  [
    "Codex, no-credits, zero credits",
    {
      providerType: "codex",
      gateway: false,
      pinned: false,
      reading: codex(0),
      policy: "no-credits",
    },
    AUTO,
  ],
  [
    "Codex, no-credits, no balance",
    {
      providerType: "codex",
      gateway: false,
      pinned: false,
      reading: codex(null),
      policy: "no-credits",
    },
    AUTO,
  ],
  [
    "Codex, pinned-only, not pinned",
    {
      providerType: "codex",
      gateway: false,
      pinned: false,
      reading: codex(null),
      policy: "pinned-only",
    },
    MANUAL,
  ],
  [
    "Codex, pinned-only, pinned",
    {
      providerType: "codex",
      gateway: false,
      pinned: true,
      reading: codex(null),
      policy: "pinned-only",
    },
    PINNED,
  ],
];

describe("profileLaunchPayer", () => {
  it.each(table)("%s", (_label, input, expected) => {
    expect(profileLaunchPayer(input as never)).toEqual(expected);
  });

  it("uses quota-gate, the default applied while the Codex payer question is open", () => {
    expect(PROFILE_OTHER_PAYER_POLICY).toBe("quota-gate");
  });
});

describe("claudeMeasuredSubscription (copy of the mover's rule)", () => {
  it("accepts a Pro or Max plan with extra usage off, and nothing else", () => {
    expect(claudeMeasuredSubscription(max as never)).toBe(true);
    expect(claudeMeasuredSubscription({ ...max, planLabel: "Pro" } as never)).toBe(true);
    expect(claudeMeasuredSubscription({ ...max, planLabel: "Team" } as never)).toBe(false);
    expect(claudeMeasuredSubscription({ ...max, details: [] } as never)).toBe(false);
    expect(claudeMeasuredSubscription({ ...max, status: "error" } as never)).toBe(false);
    expect(claudeMeasuredSubscription(undefined)).toBe(false);
  });
});
