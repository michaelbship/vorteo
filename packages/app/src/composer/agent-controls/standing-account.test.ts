import { describe, expect, it } from "vitest";
import { standingAccount, standingAccountNote, startTarget } from "./standing-account";

const GATEWAY = "gateway-account-studio";
const offered = ["claude-home", "claude-work", GATEWAY];
const built = { remembered: "run-on-gateway", workspaceDefault: "default-wins" } as const;

describe("the account a new thread stands on", () => {
  it("is the workspace default first, then the remembered pay-per-use account", () => {
    expect(
      standingAccount({
        workspaceAccount: "claude-work",
        rememberedAccount: GATEWAY,
        offered,
        decisions: built,
      }),
    ).toEqual({ provider: "claude-work", reason: "workspace-default", pinned: true });
    expect(
      standingAccount({
        workspaceAccount: null,
        rememberedAccount: GATEWAY,
        offered,
        decisions: built,
      }),
    ).toEqual({ provider: GATEWAY, reason: "remembered", pinned: true });
  });

  it("counts an account only while the draft can launch on it", () => {
    expect(
      standingAccount({
        workspaceAccount: "claude-gone",
        rememberedAccount: "gateway-account-gone",
        offered,
        decisions: built,
      }),
    ).toBeUndefined();
  });

  it('"order-decides" restores no account; "order-only" starts there without pinning', () => {
    const alternatives = { remembered: "order-decides", workspaceDefault: "order-only" } as const;
    expect(
      standingAccount({
        workspaceAccount: null,
        rememberedAccount: GATEWAY,
        offered,
        decisions: alternatives,
      }),
    ).toBeUndefined();
    expect(
      standingAccount({
        workspaceAccount: "claude-work",
        rememberedAccount: undefined,
        offered,
        decisions: alternatives,
      }),
    ).toEqual({ provider: "claude-work", reason: "workspace-default", pinned: false });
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
    expect(standingAccountNote({ provider: GATEWAY, reason: "workspace-default" })).toBe(
      "This workspace's default account. This account is paid per use.",
    );
    expect(
      standingAccountNote({ provider: "claude-work", reason: "workspace-default" }),
    ).toBeUndefined();
  });
});
