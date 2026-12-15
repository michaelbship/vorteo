import { describe, expect, it } from "vitest";
import type { AccountOrderRowStatus, AccountOrderStatus } from "@getpaseo/protocol/account-order";
import {
  accountOrderLine,
  accountOrderSettingsReason,
  accountOrderRefetchMs,
  currentAccountOrderStatus,
  topOfQuotaList,
} from "./account-order-line";
import type { QuotaAccount } from "./global-quota";

const BACK_MON = "2026-12-14T17:00:00.000Z";
const BACK_SUN = "2026-12-13T23:00:00.000Z";

type Row = Partial<AccountOrderRowStatus> & Pick<AccountOrderRowStatus, "providerId">;

function row(input: Row): AccountOrderRowStatus {
  return {
    account: input.providerId ?? "",
    movable: true,
    eligible: false,
    reason: "room",
    remainingPct: null,
    resetsAt: null,
    threads: 0,
    heldOff: 0,
    ...input,
  };
}

function status(rows: Row[], enabled = true): AccountOrderStatus {
  return {
    enabled,
    model: "fixture-model",
    rows: rows.map(row),
    now: null,
    next: null,
  };
}

function bar(providerId: string, name: string, extra: Partial<QuotaAccount> = {}): QuotaAccount {
  return {
    providerId,
    name,
    plan: "Max 20x",
    source: null,
    running: 0,
    windows: [],
    balances: [],
    details: [],
    remaining: 50,
    resetsAt: BACK_MON,
    credits: null,
    observed: false,
    status: null,
    failing: false,
    disconnected: false,
    fetchedAt: null,
    attention: false,
    ...extra,
  };
}

const bars = [
  bar("claude-home", "Home"),
  bar("claude-studio", "Studio"),
  bar("claude-work", "Work"),
  bar("codex-lab", "Lab"),
];
const lab = {
  providerId: "codex-lab",
  movable: false,
  reason: "unsupported",
  threads: 9,
};

describe("the usage panel's account order line", () => {
  it.each<[string, AccountOrderStatus | null, ReturnType<typeof accountOrderLine>]>([
    ["no status read (older host or failed read)", null, null],
    [
      "moves off",
      status(
        [
          { providerId: "claude-home", threads: 2, eligible: true },
          { providerId: "claude-studio", eligible: true },
        ],
        false,
      ),
      null,
    ],
    [
      "fewer than two accounts that move, however many others there are",
      status([{ providerId: "claude-home", threads: 2 }, lab]),
      null,
    ],
    [
      "no thread on an account that moves",
      status([
        { providerId: "claude-home", eligible: true },
        { providerId: "claude-studio", eligible: true },
        lab,
      ]),
      { kind: "idle" },
    ],
    [
      "the busiest account's threads have somewhere to go",
      status([
        { providerId: "claude-home", threads: 1, eligible: true },
        { providerId: "claude-studio", threads: 3, eligible: true },
        { providerId: "claude-work", eligible: true },
        lab,
      ]),
      { kind: "move", from: "Studio", to: "Home" },
    ],
    [
      "the busiest account is back within 15 minutes",
      status([
        {
          providerId: "claude-home",
          threads: 2,
          reason: "resets-soon",
          resetsAt: BACK_SUN,
        },
        { providerId: "claude-studio", eligible: true },
      ]),
      { kind: "soon", account: "Home", at: BACK_SUN },
    ],
    [
      "nowhere to go: the wait runs to the earliest return, naming a skipped account with usage",
      status([
        { providerId: "claude-home", threads: 2 },
        { providerId: "claude-studio", reason: "route", routeCause: "extra-usage" },
        { providerId: "claude-work", reason: "out", resetsAt: BACK_SUN },
      ]),
      {
        kind: "wait",
        from: "Home",
        until: BACK_SUN,
        skipped: { names: ["Studio"], why: "extra-usage" },
      },
    ],
    [
      "every account out",
      status([
        {
          providerId: "claude-home",
          threads: 2,
          reason: "out",
          resetsAt: BACK_MON,
        },
        { providerId: "claude-studio", reason: "out", resetsAt: BACK_SUN },
      ]),
      { kind: "all-out", until: BACK_SUN },
    ],
    [
      "every account out with no reset known",
      status([
        { providerId: "claude-home", threads: 2, reason: "out" },
        { providerId: "claude-studio", reason: "out" },
      ]),
      { kind: "all-out", until: BACK_MON },
    ],
    [
      "readings out of date, never called no room",
      status([
        { providerId: "claude-home", threads: 2, reason: "low" },
        { providerId: "claude-studio", reason: "unmeasured" },
      ]),
      { kind: "stale" },
    ],
  ])("%s", (_name, input, expected) => {
    expect(accountOrderLine(input, bars)).toEqual(expected);
  });

  it("knows no return time when no account reports one", () => {
    const noTimes = [
      bar("claude-home", "Home", { resetsAt: null }),
      bar("claude-studio", "Studio", { resetsAt: null }),
    ];
    const line = accountOrderLine(
      status([
        { providerId: "claude-home", threads: 2, reason: "out" },
        { providerId: "claude-studio", reason: "out" },
      ]),
      noTimes,
    );
    expect(line).toEqual({ kind: "all-out", until: null });
  });

  it.each([
    ["the host found a plan other than Pro or Max", "plan", "plan"],
    ["the host found extra usage on", "extra-usage", "extra-usage"],
    // An older host sends no cause; the panel's own reading is never used to guess one.
    ["an older host sent no cause", undefined, "unknown"],
  ] as const)(
    "names a skipped account's cause only from the judged reading: %s",
    (_name, cause, why) => {
      const line = accountOrderLine(
        status([
          { providerId: "claude-home", threads: 2 },
          { providerId: "claude-studio", reason: "route", ...(cause ? { routeCause: cause } : {}) },
        ]),
        // The panel's own reading of Studio says Max, whatever the host found.
        [bar("claude-home", "Home"), bar("claude-studio", "Studio", { plan: "Max 20x" })],
      );
      expect(line).toMatchObject({ kind: "wait", skipped: { names: ["Studio"], why } });
    },
  );
});

describe("the top of the usage list", () => {
  it.each([
    [{ kind: "idle" } as const, true, "order"],
    [{ kind: "idle" } as const, false, "order"],
    [null, true, "best"],
    [null, false, null],
  ] as const)("line %j with a best choice %s shows %s", (line, best, expected) => {
    expect(topOfQuotaList(line, best)).toBe(expected);
  });
});

describe("how often the panel asks", () => {
  it("stops asking once the host says moves are off, and follows them while on", () => {
    expect(accountOrderRefetchMs(undefined)).toBe(60_000);
    expect(accountOrderRefetchMs(status([], true))).toBe(60_000);
    expect(accountOrderRefetchMs(status([], false))).toBe(false);
  });
});

describe("what the panel shows from the last read", () => {
  it("shows nothing while the host is disconnected or lacks the read, or the read failed", () => {
    const last = status([], true);
    expect(currentAccountOrderStatus({ enabled: true, failed: false, data: last })).toBe(last);
    expect(currentAccountOrderStatus({ enabled: false, failed: false, data: last })).toBeNull();
    expect(currentAccountOrderStatus({ enabled: true, failed: true, data: last })).toBeNull();
  });
});

describe("the reason under an account in Settings", () => {
  it("names a cause only from the reading the host judged", () => {
    const route = (routeCause?: string) =>
      row({ providerId: "claude-studio", reason: "route", ...(routeCause ? { routeCause } : {}) });
    expect(accountOrderSettingsReason({ setupToken: false, row: route("extra-usage") })).toContain(
      "extra usage",
    );
    expect(accountOrderSettingsReason({ setupToken: false, row: route("plan") })).toContain(
      "Pro and Max",
    );
    expect(accountOrderSettingsReason({ setupToken: false, row: route() })).toBeNull();
  });
});
