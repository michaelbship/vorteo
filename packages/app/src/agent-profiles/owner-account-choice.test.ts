import { describe, expect, it } from "vitest";
import { withPressedAccount } from "./internal/owner-account-choice";

// S3: every place the owner presses an account for this draft marks the launch. Both the
// account menu's Activate and a press in the inline profile list go through the menu's
// `apply`, which passes their choices through `withPressedAccount`; "Use account defaults"
// marks its launch directly.
describe("the owner's pick of account in the profile menu", () => {
  it("Activate on the account the owner pressed marks the launch as the owner's pick", () => {
    expect(withPressedAccount({ provider: "claude-home" }, "claude-home")).toEqual({
      provider: "claude-home",
      chosenByOwner: true,
    });
  });

  it("an inline profile press on the pressed account keeps the pick", () => {
    expect(
      withPressedAccount({ provider: "claude-home", thinkingOptionId: "high" }, "claude-home"),
    ).toEqual({ provider: "claude-home", thinkingOptionId: "high", chosenByOwner: true });
  });

  it("a profile press with no account pressed is not an account pick", () => {
    expect(withPressedAccount({ provider: "claude-home" }, undefined)).toEqual({
      provider: "claude-home",
    });
    expect(withPressedAccount({ provider: "claude-work" }, "claude-home")).toEqual({
      provider: "claude-work",
    });
  });
});
