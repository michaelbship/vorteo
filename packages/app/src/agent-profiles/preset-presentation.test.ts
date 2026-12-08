import { expect, it } from "vitest";
import { generatedPresetNickname, presetNickname } from "./nickname";
import { selectedPresetPresentation } from "./selected-preset-presentation";

it("shows selected nicknames and quota rings", () => {
  const result = selectedPresetPresentation({
    selectedProfileId: "secondary",
    selectedProfileName: "Codex 2 Astra Medium",
    currentProvider: "codex-secondary",
    definitions: [
      {
        id: "secondary",
        name: "Codex 2 Astra Medium",
        nickname: "C2-AM",
        provider: "codex-secondary",
      },
    ],
    now: 100,
    view: {
      kind: "ready",
      isRefreshing: false,
      payload: {
        requestId: "test",
        fetchedAt: new Date(0).toISOString(),
        providers: [
          {
            providerId: "codex-secondary",
            displayName: "Codex Secondary",
            status: "available",
            planLabel: null,
            windows: [{ id: "weekly", label: "Weekly", remainingPct: 50 }],
          },
        ],
      },
    },
  });
  expect(result.triggerLabel).toBe("C2-AM");
  expect(result.showRing).toBe(true);
  expect(result.accessibilityLabel).toContain("50 percent remaining");
});

it("generates nicknames and preserves separately editable overrides", () => {
  expect(generatedPresetNickname("Codex 2 Astra Medium")).toBe("C2-AM");
  expect(generatedPresetNickname("Local Fast")).toBe("LF");
  expect(presetNickname({ name: "Codex 2 Astra Medium", nickname: " My coder " })).toBe("My coder");
  expect(presetNickname({ name: "Codex 2 Astra Medium", nickname: " " })).toBe("C2-AM");
});

it("reads the ring for the thread's model and keeps the account beside it", () => {
  const view = {
    kind: "ready" as const,
    isRefreshing: false,
    payload: {
      requestId: "test",
      fetchedAt: new Date(0).toISOString(),
      providers: [
        {
          providerId: "claude-two",
          displayName: "Claude Two",
          status: "available" as const,
          planLabel: null,
          windows: [
            { id: "weekly", label: "Weekly", remainingPct: 60 },
            {
              id: "weekly_model_fable",
              label: "Weekly · Fable",
              remainingPct: 0,
              claudeModelFamily: "fable" as const,
            },
          ],
        },
      ],
    },
  };
  const ring = (currentModel: string) =>
    selectedPresetPresentation({
      selectedProfileId: "claude",
      currentProvider: "claude-two",
      currentModel,
      definitions: [{ id: "claude", name: "Claude Two", provider: "claude-two" }],
      now: 100,
      view,
    });
  const opus = ring("claude-opus-5-5");
  expect(opus.remaining).toBe(60);
  expect(opus.accountRemaining).toBe(null);
  const fable = ring("claude-fable-5-2");
  expect(fable.remaining).toBe(0);
  // The outer arc: the account's other models still have room.
  expect(fable.accountRemaining).toBe(60);
  expect(fable.accessibilityLabel).toContain("Fable");
  expect(fable.accessibilityLabel).toContain("60 percent");
});
