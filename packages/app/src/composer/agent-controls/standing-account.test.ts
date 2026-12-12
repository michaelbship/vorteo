import { describe, expect, it } from "vitest";
import { standingAccount, standingAccountNote, startTarget } from "./standing-account";

const GATEWAY = "gateway-account-studio";
const offered = ["claude-home", "claude-work", GATEWAY];
const decided = { remembered: "run-on-gateway" } as const;

describe("the account a new thread stands on", () => {
  it("is the remembered pay-per-use account", () => {
    expect(standingAccount({ rememberedAccount: GATEWAY, offered, decisions: decided })).toEqual({
      provider: GATEWAY,
      reason: "remembered",
      pinned: true,
    });
  });

  it("counts an account only while the draft can launch on it", () => {
    expect(
      standingAccount({ rememberedAccount: "gateway-account-gone", offered, decisions: decided }),
    ).toBeUndefined();
  });

  it('"order-decides" restores no account', () => {
    expect(
      standingAccount({
        rememberedAccount: GATEWAY,
        offered,
        decisions: { remembered: "order-decides" },
      }),
    ).toBeUndefined();
  });

  it("pins only when the thread starts on the standing account", () => {
    const choice = { provider: GATEWAY, reason: "remembered", pinned: true } as const;
    const fits = (_profile: string, account: string) => account === GATEWAY;
    expect(startTarget({ remembered: "p", choice, fits, fallback: () => undefined })).toEqual({
      target: { id: "p", provider: GATEWAY },
      pin: choice,
    });
    // The remembered profile cannot run there: that account's default profile decides.
    expect(
      startTarget({
        remembered: "p",
        choice,
        fits: () => false,
        fallback: () => ({ id: "d", provider: "claude-home" }),
      }),
    ).toEqual({ target: { id: "d", provider: "claude-home" }, pin: undefined });
  });

  it("puts a line only under a pay-per-use account", () => {
    expect(standingAccountNote({ provider: GATEWAY, reason: "remembered" })).toBe(
      "Used last. This account is paid per use.",
    );
    expect(standingAccountNote({ provider: "claude-work", reason: "remembered" })).toBeUndefined();
  });
});
