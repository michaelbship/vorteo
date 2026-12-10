import { describe, expect, it } from "vitest";
import type { AccountOrderStatus } from "@getpaseo/protocol/account-order";
import { newThreadConfigurationReady } from "@/agent-profiles/library/new-thread-start";
import { newThreadStartFor } from "./new-thread-start-wiring";

// The composer's start wiring with the host's account-order status as useAccountOrderStatus
// returns it, through to whether Send is ready for the account it picks.
function row(providerId: string | null, reason: string) {
  return {
    account: `ref-${providerId ?? "gone"}`,
    providerId,
    movable: reason === "room",
    eligible: reason === "room",
    reason,
    remainingPct: null,
    resetsAt: null,
    threads: 0,
    heldOff: 0,
  };
}
function status(rows: ReturnType<typeof row>[]): AccountOrderStatus {
  return { enabled: true, model: null, rows, now: null, next: null };
}
const gateway = "gateway-account-studio";

function start(
  reading: { supported: boolean; status: AccountOrderStatus | null; error: string | null },
  availableProviders: string[],
) {
  const choice = newThreadStartFor(reading, { availableProfileIds: [], availableProviders });
  const provider = choice.kind === "first-account" ? choice.provider : null;
  return {
    choice,
    sendReady: newThreadConfigurationReady({ selectedProvider: provider, availableProviders }),
  };
}

describe("new-thread start wiring", () => {
  it("waits while the host's order is loading", () => {
    expect(start({ supported: true, status: null, error: null }, ["claude-work"])).toEqual({
      choice: { kind: "none" },
      sendReady: false,
    });
  });

  it("follows the status rows past a gateway the mover cannot use", () => {
    const reading = {
      supported: true,
      status: status([
        row(gateway, "unsupported"),
        row("claude-zeta", "room"),
        row("claude-alpha", "room"),
      ]),
      error: null,
    };
    expect(start(reading, ["claude-alpha", "claude-zeta", gateway])).toEqual({
      choice: { kind: "first-account", provider: "claude-zeta" },
      sendReady: true,
    });
  });

  it("starts on a gateway that is the only launchable account, with Send ready", () => {
    const reading = {
      supported: true,
      status: status([row(gateway, "unsupported"), row("claude-work", "not-ready")]),
      error: null,
    };
    expect(start(reading, [gateway])).toEqual({
      choice: { kind: "first-account", provider: gateway },
      sendReady: true,
    });
  });

  it("still starts when the host can't report an order", () => {
    expect(start({ supported: false, status: null, error: null }, ["codex"])).toEqual({
      choice: { kind: "first-account", provider: "codex" },
      sendReady: true,
    });
    expect(start({ supported: true, status: null, error: "boom" }, ["codex"])).toEqual({
      choice: { kind: "first-account", provider: "codex" },
      sendReady: true,
    });
  });
});
