import { describe, expect, it } from "vitest";
import { retryAgentConfig } from "./new-workspace-retry";

// N2's retry gap: a retry from the workspace tab after the first agent failed.
describe("a retry after the first agent failed", () => {
  const initial = { provider: "claude-work", cwd: "/work", accountChosenByOwner: true };

  it("keeps the owner's pick of account when it retries on that account", () => {
    expect(retryAgentConfig(initial, { provider: "claude-work", cwd: "/tab" }, "/work")).toEqual({
      provider: "claude-work",
      cwd: "/work",
      accountChosenByOwner: true,
    });
  });

  it("does not carry the pick to another account the tab moved to", () => {
    expect(retryAgentConfig(initial, { provider: "claude-home", cwd: "/tab" }, "/work")).toEqual({
      provider: "claude-home",
      cwd: "/work",
    });
  });

  it("adds nothing when the owner never picked the account", () => {
    expect(
      retryAgentConfig(
        { provider: "claude-work", cwd: "/work" },
        { provider: "claude-work", cwd: "/tab" },
        "/w",
      ),
    ).toEqual({ provider: "claude-work", cwd: "/w" });
  });
});
