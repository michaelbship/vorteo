import { describe, expect, it, vi } from "vitest";
import { offersStopTurn, switchThreadProfile } from "./switch-thread";

const target = { provider: "codex-two", profileId: "other", reason: "quota" as const };

function client() {
  return {
    cancelAgent: vi.fn().mockResolvedValue(undefined),
    switchAgentProfile: vi.fn().mockResolvedValue(undefined),
  };
}

describe("switching a thread's account", () => {
  it("requests stop and switch together without exposing an idle turn to the queue", async () => {
    const api = client();
    await switchThreadProfile(api, "agent", () => target, { stopTurn: true, onStage: vi.fn() });
    expect(api.cancelAgent).not.toHaveBeenCalled();
    expect(api.switchAgentProfile).toHaveBeenCalledExactlyOnceWith("agent", {
      ...target,
      stopTurn: true,
    });
  });

  it("ties the switch to this turn without sending a cancellation", async () => {
    const api = client();
    await switchThreadProfile(api, "agent", () => target, {
      afterTurnId: "turn",
      stopTurn: false,
      onStage: vi.fn(),
    });
    expect(api.switchAgentProfile).toHaveBeenCalledExactlyOnceWith("agent", {
      ...target,
      afterTurnId: "turn",
    });
    expect(api.cancelAgent).not.toHaveBeenCalled();
  });

  it("does not fall back to separate requests when the Host refuses", async () => {
    const api = client();
    api.switchAgentProfile.mockRejectedValue(new Error("The turn could not be stopped."));
    await expect(
      switchThreadProfile(api, "agent", () => target, { stopTurn: true, onStage: vi.fn() }),
    ).rejects.toThrow("The turn could not be stopped.");
    expect(api.cancelAgent).not.toHaveBeenCalled();
    expect(api.switchAgentProfile).toHaveBeenCalledTimes(1);
  });

  it("switches an idle thread without stopping it and surfaces the daemon's refusal", async () => {
    const api = client();
    api.switchAgentProfile.mockRejectedValue(new Error("Wait for the current turn."));
    const onStage = vi.fn();
    await expect(
      switchThreadProfile(api, "agent", () => target, { stopTurn: false, onStage }),
    ).rejects.toThrow("Wait for the current turn.");
    expect(api.cancelAgent).not.toHaveBeenCalled();
    expect(onStage).not.toHaveBeenCalled();
    expect(api.switchAgentProfile).toHaveBeenCalledWith("agent", target);
  });

  it("offers to stop only a running turn, not a leftover permission request", () => {
    expect(offersStopTurn({ status: "running" })).toBe(true);
    const permissionOnly = { status: "idle", pendingPermissions: [{ id: "permission" }] };
    expect(offersStopTurn(permissionOnly)).toBe(false);
    expect(offersStopTurn(null)).toBe(false);
  });
});
