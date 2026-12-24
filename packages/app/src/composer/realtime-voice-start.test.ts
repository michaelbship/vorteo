import { afterEach, describe, expect, it, vi } from "vitest";
import { startRealtimeVoiceIfAvailable } from "./realtime-voice-start";

describe("startRealtimeVoiceIfAvailable", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("toasts without calling startVoice or console.error when voice mode is disabled", () => {
    const startVoice = vi.fn().mockResolvedValue(undefined);
    const onErrorToast = vi.fn();
    const beforeStart = vi.fn();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const started = startRealtimeVoiceIfAvailable({
      voice: { startVoice },
      serverId: "srv-1",
      agentId: "agent-1",
      unavailableMessage: "Voice mode is off. Turn it on in Settings > Voice.",
      logPrefix: "[Composer] Failed to start voice mode",
      formatError: (error) => (error instanceof Error ? error.message : String(error)),
      onErrorToast,
      beforeStart,
    });

    expect(started).toBe(false);
    expect(beforeStart).not.toHaveBeenCalled();
    expect(startVoice).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
    expect(onErrorToast).toHaveBeenCalledWith("Voice mode is off. Turn it on in Settings > Voice.");
  });

  it("logs and toasts unexpected startVoice failures when voice mode is enabled", async () => {
    const failure = new Error("Microphone permission denied");
    const startVoice = vi.fn().mockRejectedValue(failure);
    const onErrorToast = vi.fn();
    const beforeStart = vi.fn();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const started = startRealtimeVoiceIfAvailable({
      voice: { startVoice },
      serverId: "srv-1",
      agentId: "agent-1",
      unavailableMessage: null,
      logPrefix: "[Composer] Failed to start voice mode",
      formatError: (error) => (error instanceof Error ? error.message : String(error)),
      onErrorToast,
      beforeStart,
    });

    expect(started).toBe(true);
    expect(beforeStart).toHaveBeenCalledTimes(1);
    expect(startVoice).toHaveBeenCalledWith("srv-1", "agent-1");
    await Promise.resolve();
    expect(consoleError).toHaveBeenCalledWith("[Composer] Failed to start voice mode", failure);
    expect(onErrorToast).toHaveBeenCalledWith("Microphone permission denied");
  });
});
