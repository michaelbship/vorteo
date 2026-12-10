import { describe, expect, it } from "vitest";
import {
  addRef,
  draftFromOrder,
  endOfOrderText,
  moveRef,
  orderCandidates,
  orderFromDraft,
  orderView,
  removeRef,
  sameDraft,
  type OrderCandidate,
} from "./account-order-draft";
import { readAccountOrderState } from "./use-account-order";
import type { QuotaAccount } from "./global-quota";

function account(providerId: string, remaining: number | null, extra: Partial<QuotaAccount> = {}) {
  return {
    providerId,
    name: providerId,
    plan: null,
    source: null,
    running: 0,
    windows: [],
    balances: [],
    details: [],
    remaining,
    resetsAt: "2026-12-10T05:00:00.000Z",
    credits: null,
    observed: false,
    status: null,
    failing: false,
    disconnected: false,
    fetchedAt: null,
    attention: false,
    ...extra,
  } satisfies QuotaAccount;
}

const candidates: OrderCandidate[] = orderCandidates({
  accounts: [account("personal", 34), account("endgame", 62), account("spare", 1)],
  gateways: [{ providerId: "gateway-account-studio", name: "Studio" }],
  refOf: (id) =>
    id === "personal" ? "installation-account/22222222-2222-4222-8222-222222222222" : id,
});
const personal = candidates[0]!.ref;

describe("account order draft", () => {
  it("seeds an unsaved order with subscriptions only, switched off", () => {
    const draft = draftFromOrder(null, candidates);
    expect(draft).toEqual({
      enabled: false,
      afterLast: "wait",
      refs: [personal, "endgame", "spare"],
      resets: {},
    });
  });

  it("round-trips a stored order, keeping reset choices the panel does not edit", () => {
    const stored = {
      version: 1 as const,
      enabled: true,
      afterLast: "ask" as const,
      rows: [{ account: "endgame", resets: { weekly: "ask" as const } }, { account: personal }],
    };
    const draft = moveRef(draftFromOrder(stored, candidates), personal, -1);
    expect(orderFromDraft(draft)).toEqual({
      ...stored,
      rows: [{ account: personal }, { account: "endgame", resets: { weekly: "ask" } }],
    });
  });

  it("moves, adds and removes rows without duplicates", () => {
    let draft = draftFromOrder(null, candidates);
    expect(moveRef(draft, personal, -1)).toBe(draft);
    draft = moveRef(draft, "spare", -1);
    expect(draft.refs).toEqual([personal, "spare", "endgame"]);
    draft = addRef(addRef(draft, "gateway-account-studio"), "gateway-account-studio");
    expect(draft.refs.at(-1)).toBe("gateway-account-studio");
    expect(draft.refs).toHaveLength(4);
    draft = removeRef(draft, "spare");
    expect(draft.refs).toEqual([personal, "endgame", "gateway-account-studio"]);
    expect(sameDraft(draft, { ...draft, refs: [...draft.refs] })).toBe(true);
  });

  it("names now and next by room, never choosing an out, unmeasured or gateway row", () => {
    const draft = {
      enabled: true,
      afterLast: "wait" as const,
      resets: {},
      refs: ["spare", "gateway-account-studio", personal, "endgame"],
    };
    const view = orderView(draft, candidates);
    expect(view.rows.map((row) => row.room)).toEqual(["out", "unknown", "room", "room"]);
    expect(view.now?.ref).toBe(personal);
    expect(view.next?.ref).toBe("endgame");
    expect(view.rows[0]!.resetsAt).toBe("2026-12-10T05:00:00.000Z");
    expect(view.outside).toEqual([]);
  });

  it("reaches the end of the order when no later row has room", () => {
    const view = orderView(
      {
        enabled: true,
        afterLast: "ask",
        resets: {},
        refs: ["endgame", "spare", "gone"],
      },
      candidates,
    );
    expect(view.now?.ref).toBe("endgame");
    expect(view.next).toBeNull();
    expect(view.atEnd).toBe(true);
    expect(view.rows[2]!.room).toBe("missing");
    expect(view.outside.map((entry) => entry.providerId)).toEqual([
      "personal",
      "gateway-account-studio",
    ]);
    expect(endOfOrderText("ask")).toBe("Ask me once what to do");
  });

  it("refuses to save a row twice through the protocol's own check", () => {
    expect(() =>
      orderFromDraft({
        enabled: true,
        afterLast: "wait",
        resets: {},
        refs: ["endgame", "endgame"],
      }),
    ).toThrow(/each account appears once/);
  });
});

describe("reading the stored order", () => {
  it("treats a later version as unusable and reports the daemon's problem", () => {
    expect(
      readAccountOrderState({
        order: { version: 2 },
        revision: 4,
        problem: null,
      }),
    ).toEqual({
      order: null,
      revision: 4,
      problem: "This order was saved by a newer Vorteo. Update this app to change it.",
    });
    expect(
      readAccountOrderState({
        order: null,
        revision: 3,
        problem: "broken file",
      }).problem,
    ).toBe("broken file");
    expect(readAccountOrderState({ order: null, revision: 5, problem: null })).toEqual({
      order: null,
      revision: 5,
      problem: null,
    });
  });
});
