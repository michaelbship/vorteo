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

const DAY = 86_400_000;

/** A Claude account's reading: its own weekly limit, and Fable's own when it has one. */
function claudeView(account: number | null, fable: number | null) {
  const resetsAt = new Date(Date.now() + 2 * DAY + 3_600_000).toISOString();
  const windows = [
    ...(account === null
      ? []
      : [{ id: "weekly", label: "Weekly", remainingPct: account, resetsAt }]),
    ...(fable === null
      ? []
      : [
          {
            id: "weekly_model_fable",
            label: "Weekly · Fable",
            remainingPct: fable,
            resetsAt,
            claudeModelFamily: "fable" as const,
          },
        ]),
  ];
  return {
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
          windows,
        },
      ],
    },
  };
}

function fableRing(account: number | null, fable: number | null, model = "claude-fable-5-2") {
  return selectedPresetPresentation({
    selectedProfileId: "claude",
    currentProvider: "claude-two",
    currentModel: model,
    definitions: [{ id: "claude", name: "Claude Two", provider: "claude-two" }],
    now: 100,
    view: claudeView(account, fable),
  });
}

// The number is the lower of the two while both have room, the account's once only the model is
// out, and zero once the account is out, since nothing can run; only then is it marked used up.
// Anything between 0 and 1 shows as 1. Without an account-wide reading, the thread's model shows
// alone, and another model's limit is never shown as the account's.
it.each<[string, number | null, number | null, string, number | null, boolean]>([
  ["neither is out and the model is lower", 82, 9, "claude-fable-5-2", 9, false],
  ["neither is out and the account is lower", 60, 85, "claude-fable-5-2", 60, false],
  ["the model is out", 82, 0, "claude-fable-5-2", 82, false],
  ["the account is out", 0, 40, "claude-fable-5-2", 0, true],
  ["both are out", 0, 0, "claude-fable-5-2", 0, true],
  ["the model has under 1% left", 80, 0.4, "claude-fable-5-2", 1, false],
  ["the account has under 1% left", 0.4, 85, "claude-fable-5-2", 1, false],
  ["the model has no limit of its own", 82, null, "claude-fable-5-2", 82, false],
  ["the account alone is out", 0, null, "claude-fable-5-2", 0, true],
  ["there is no reading", null, null, "claude-fable-5-2", null, false],
  [
    "the account reports only Fable's limit and the thread is on Fable",
    null,
    50,
    "claude-fable-5-2",
    50,
    false,
  ],
  [
    "the account reports only Fable's limit and the thread is on Opus",
    null,
    0,
    "claude-opus-5-5",
    null,
    false,
  ],
])("reads the ring when %s", (_, account, fable, model, number, usedUp) => {
  const { ring } = fableRing(account, fable, model);
  expect(ring.value).toBe(number);
  expect(ring.exhausted).toBe(usedUp);
  // A limit is only ever shown as the account's when the account reported one.
  expect(ring.account === null).toBe(account === null);
});

it("names both limits, and when a used-up one is back, in the spoken label", () => {
  expect(fableRing(0, 40).accessibilityLabel).toMatch(
    /account used up, back in 2 days, Fable 40 percent left/,
  );
});
