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

it.each<[string, number | null, number | null, number | null, RegExp]>([
  [
    "neither is out and the model is lower",
    82,
    9,
    9,
    /account 82 percent left, Fable 9 percent left/,
  ],
  [
    "neither is out and the account is lower",
    60,
    85,
    60,
    /account 60 percent left, Fable 85 percent left/,
  ],
  ["the model is out", 82, 0, 82, /account 82 percent left, Fable used up, back in 2 days/],
  ["the account is out", 0, 40, 0, /account used up, back in 2 days, Fable 40 percent left/],
  ["both are out", 0, 0, 0, /account used up, back in 2 days, Fable used up, back in 2 days/],
  ["the model has no limit of its own", 82, null, 82, /, 82 percent remaining/],
  ["the account alone is out", 0, null, 0, /, 0 percent remaining, back in 2 days/],
  ["there is no reading", null, null, null, /^Profile \([^)]*\)$/],
])(
  "reads the ring's number and spoken label for a Fable thread when %s",
  (_, account, fable, number, spoken) => {
    const result = selectedPresetPresentation({
      selectedProfileId: "claude",
      currentProvider: "claude-two",
      currentModel: "claude-fable-5-2",
      definitions: [{ id: "claude", name: "Claude Two", provider: "claude-two" }],
      now: 100,
      view: claudeView(account, fable),
    });
    // The lower of the two while both have room, the account's when only the model is out, and
    // zero once the account is out, since nothing can run.
    expect(result.remaining).toBe(number);
    expect(result.accessibilityLabel).toMatch(spoken);
  },
);
