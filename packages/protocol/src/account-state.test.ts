import { describe, expect, it } from "vitest";
import { accountState, isFoundAccount, type AccountStateInput } from "./account-state.js";

describe("accountState", () => {
  // Every row of the rule: saved choice × kind × signed in × removed × excluded.
  const cases: [AccountStateInput, ReturnType<typeof accountState>][] = [
    [{ choice: false, kind: "found", signedIn: true }, "off"],
    [{ choice: false, kind: "added", signedIn: true }, "off"],
    [{ choice: true, kind: "found", signedIn: false }, "on"],
    [{ choice: true, kind: "added", signedIn: undefined }, "on"],
    [{ choice: undefined, kind: "added", signedIn: false }, "on"],
    [{ choice: undefined, kind: "found", signedIn: true }, "on"],
    [{ choice: undefined, kind: "found", signedIn: false }, "absent"],
    [{ choice: undefined, kind: "found", signedIn: undefined }, "absent"],
    [{ choice: true, kind: "added", signedIn: true, removed: true }, "absent"],
    [{ choice: true, kind: "found", signedIn: true, excluded: true }, "off"],
    [{ choice: undefined, kind: "found", signedIn: false, excluded: true }, "off"],
  ];
  it.each(cases)("%j is %s", (input, expected) => {
    expect(accountState(input)).toBe(expected);
  });
});

describe("isFoundAccount", () => {
  it("is a provider's own sign-in, not an installation account or a custom provider", () => {
    expect(isFoundAccount("claude", undefined)).toBe(true);
    expect(isFoundAccount("claude", { enabled: true } as object)).toBe(true);
    expect(
      isFoundAccount("claude-account-1", { installationAccountId: "id", extends: "claude" }),
    ).toBe(false);
    expect(isFoundAccount("work-claude", { extends: "claude" })).toBe(false);
  });
});
