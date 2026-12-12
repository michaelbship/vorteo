import { expect, test } from "vitest";
import type { AccountOrderStatus } from "@getpaseo/protocol/account-order";
import { accountOrderLines } from "./account-order-lines";

function row(providerId: string, threads: number, reason: "room" | "no-room") {
  return {
    account: providerId,
    providerId,
    threads,
    heldOff: 0,
    remainingPct: null,
    resetsAt: null,
    movable: true,
    eligible: reason === "room",
    reason,
  };
}

test("threads on names where the daemon counts threads, not the first account with room", () => {
  // Home recovered, but every thread moved to Studio earlier and stays there.
  const status: AccountOrderStatus = {
    enabled: true,
    model: "claude-opus-4-6",
    rows: [row("home", 0, "room"), row("studio", 3, "room")],
    now: "home",
    next: "studio",
  };
  const lines = accountOrderLines(status, (entry) => entry.providerId ?? entry.account);
  expect(lines.threadsOn).toBe("Threads on: studio (3)");
  expect(lines.firstWithRoom).toBe("First with room: home");
  expect(lines.nextWithRoom).toBe("Next with room: studio");
  expect(lines.stays).toContain("never move back up the order");
});

test("with no threads and no room the lines say so plainly", () => {
  const status: AccountOrderStatus = {
    enabled: true,
    model: null,
    rows: [row("home", 0, "no-room")],
    now: null,
    next: null,
  };
  const lines = accountOrderLines(status, (entry) => entry.providerId ?? entry.account);
  expect(lines.threadsOn).toBe("Threads on: none yet");
  expect(lines.firstWithRoom).toBe("First with room: no account in the order has room");
  expect(lines.nextWithRoom).toBe("Next with room: none");
});

test("the no-move-back line is only shown while moves are on", () => {
  const off: AccountOrderStatus = {
    enabled: false,
    model: null,
    rows: [row("home", 1, "room")],
    now: "home",
    next: null,
  };
  expect(accountOrderLines(off, (entry) => entry.account).stays).toBeNull();
  expect(accountOrderLines({ ...off, enabled: true }, (entry) => entry.account).stays).toContain(
    "never move back",
  );
});

test("an account at its limit that resets within 15 minutes is called resets soon", () => {
  const status: AccountOrderStatus = {
    enabled: true,
    model: null,
    rows: [{ ...row("spare", 0, "no-room"), reason: "resets-soon" }, row("studio", 0, "room")],
    now: "spare",
    next: "studio",
  };
  const lines = accountOrderLines(status, (entry) => entry.account);
  expect(lines.firstWithRoom).toBe("Resets soon: spare (threads wait for it)");
  expect(lines.nextWithRoom).toBe("Next with room: studio");
});
