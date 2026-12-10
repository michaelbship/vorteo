import type { AccountOrder } from "@getpaseo/protocol/account-order";
import type { ProviderUsageWindow } from "@getpaseo/protocol/messages";
import { expect, test } from "vitest";
import { decideMove, type RowFacts } from "./walk.js";

const NOW = Date.parse("2026-12-09T18:00:00Z");
const MODEL = "claude-test-opus";
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

function window(remainingPct: number, resetMinutes = 120): ProviderUsageWindow {
  return { id: "weekly", label: "Weekly", remainingPct, resetsAt: at(resetMinutes) };
}

function account(ref: string, remainingPct: number, overrides: Partial<RowFacts> = {}): RowFacts {
  return {
    ref,
    providerId: ref,
    providerType: "claude",
    ready: true,
    exactModel: MODEL,
    route: "subscription",
    usage: { fetchedAt: at(-1), windows: [window(remainingPct)] },
    stop: null,
    ...overrides,
  };
}

function select(
  rows: readonly RowFacts[],
  options: {
    ordered?: readonly string[];
    providerId?: string;
    enabled?: boolean;
    leftUntil?: ReadonlyMap<string, number>;
  } = {},
) {
  const order: AccountOrder = {
    version: 1,
    enabled: options.enabled ?? true,
    rows: (options.ordered ?? rows.map(({ ref }) => ref)).map((ref) => ({ account: ref })),
    afterLast: "ask",
  };
  return decideMove({
    order,
    rows,
    thread: {
      providerId: options.providerId ?? "home",
      providerType: "claude",
      model: MODEL,
      leftUntil: options.leftUntil ?? new Map(),
    },
    nowMs: NOW,
  });
}

test("moves at 1% on the binding window and follows the stored order", () => {
  const session = { ...window(1), id: "session", label: "Session" };
  const home = account("home", 80, {
    usage: { fetchedAt: at(-1), windows: [window(80), session] },
  });
  expect(
    select([home, account("third", 90), account("second", 30)], {
      ordered: ["home", "second", "third"],
    }),
  ).toEqual({
    kind: "move",
    fromRow: 0,
    toRow: 1,
    toProviderId: "second",
    model: MODEL,
    why: "below",
    binding: { windowId: "session", label: "Session", remainingPct: 1, resetsAt: at(120) },
    fromResetsAt: at(120),
  });
  const forecast = { ...window(1.01), runsOutAt: at(1) };
  expect(
    select([
      account("home", 1.01, { usage: { fetchedAt: at(-1), windows: [forecast] } }),
      account("second", 90),
    ]),
  ).toEqual({ kind: "stay", reason: "room" });
});

test("waits for a reset at 15 minutes only when all limited windows recover", () => {
  const imminent = { ...window(0, 15), id: "session", label: "Session" };
  const studio = account("studio", 80);
  const home = account("home", 0, {
    usage: { fetchedAt: at(-1), windows: [imminent, window(20)] },
  });
  expect(select([home, studio])).toEqual({ kind: "stay", reason: "resets-soon" });
  expect(
    select([{ ...home, usage: { fetchedAt: at(-1), windows: [imminent, window(1)] } }, studio]),
  ).toMatchObject({ kind: "move", why: "out", toProviderId: "studio", fromResetsAt: at(120) });
});

test("ignores stale current measurements while retaining an explicit quota stop", () => {
  const home = account("home", 0, { usage: { fetchedAt: at(-6), windows: [window(0)] } });
  const studio = account("studio", 80);
  expect(select([home, studio])).toEqual({ kind: "stay", reason: "unmeasured" });
  expect(select([{ ...home, stop: { resetsAt: at(90) } }, studio])).toMatchObject({
    kind: "move",
    why: "out",
    toProviderId: "studio",
    fromResetsAt: at(90),
  });
});

test("a measurement from before a known natural reset cannot force a move", () => {
  const home = account("home", 0, { usage: { fetchedAt: at(-2), windows: [window(0, -1)] } });
  expect(select([home, account("studio", 80)])).toEqual({
    kind: "stay",
    reason: "unmeasured",
  });
});

test("skips excluded, incompatible, paid and unmeasured destinations", () => {
  const rows = [
    account("home", 1),
    account("unlisted", 90),
    account("disabled", 90, { ready: false }),
    account("other", 90, { providerType: "codex" }),
    account("wrong-model", 90, { exactModel: "claude-test-sonnet" }),
    account("paid", 90, { route: "manual" }),
    account("unmetered", 90, { usage: null }),
    account("stale", 90, { usage: { fetchedAt: at(-6), windows: [window(90)] } }),
    account("empty-reading", 90, { usage: { fetchedAt: at(-1), windows: [] } }),
    account("also-low", 1),
    account("studio", 30),
  ];
  expect(
    select(rows, { ordered: rows.filter(({ ref }) => ref !== "unlisted").map(({ ref }) => ref) }),
  ).toMatchObject({ kind: "move", toProviderId: "studio" });
});

test("keeps a thread on an account outside the order or while the order is off", () => {
  const rows = [account("home", 1), account("studio", 80)];
  expect(select(rows, { ordered: ["studio"] })).toEqual({ kind: "stay", reason: "left-out" });
  expect(select(rows, { enabled: false })).toEqual({ kind: "stay", reason: "order-off" });
});

test("does not return to a recently left account before its reset", () => {
  const rows = [account("home", 80), account("studio", 1)];
  const options = { providerId: "studio" };
  expect(select(rows, { ...options, leftUntil: new Map([["home", NOW + 1]]) })).toEqual({
    kind: "stay",
    reason: "no-room",
  });
  expect(select(rows, { ...options, leftUntil: new Map([["home", NOW]]) })).toMatchObject({
    kind: "move",
    toProviderId: "home",
  });
});

test("waits when exhausted and considers reset times only for eligible rows", () => {
  expect(
    select([
      account("home", 0),
      account("paid", 0, { route: "manual", stop: { resetsAt: at(5) } }),
      account("studio", 0, { usage: null, stop: { resetsAt: at(45) } }),
    ]),
  ).toEqual({ kind: "wait", afterLast: "ask", earliestResetAt: at(45) });
});
