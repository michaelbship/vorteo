import { expect, it } from "vitest";
import type { ProviderUsageView } from "@/provider-usage/types";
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

it("reads the thread's effective model when it differs from the profile", () => {
  const view: ProviderUsageView = {
    kind: "ready",
    isRefreshing: false,
    payload: {
      requestId: "test",
      fetchedAt: new Date(0).toISOString(),
      providers: [
        {
          providerId: "claude-example",
          displayName: "Claude",
          status: "available",
          planLabel: null,
          windows: [
            {
              id: "weekly_model_fable",
              label: "Weekly · Fable",
              remainingPct: 0,
              claudeModelFamily: "fable",
            },
            {
              id: "weekly_model_opus",
              label: "Weekly · Opus",
              remainingPct: 75,
              claudeModelFamily: "opus",
            },
          ],
        },
      ],
    },
  };
  const input = {
    selectedProfileId: "profile",
    definitions: [{ id: "profile", name: "Fable", provider: "claude-example", model: "fable" }],
    view,
    now: 0,
  };
  expect(selectedPresetPresentation(input).remaining).toBe(0);
  expect(selectedPresetPresentation({ ...input, currentModel: "opus" })).toMatchObject({
    remaining: 75,
    showRing: true,
  });
  expect(selectedPresetPresentation({ ...input, currentModel: "sonnet" }).showRing).toBe(false);
});

const DAY = 86_400_000;

function claudeSplitView(account: number | null, fable: number | null): ProviderUsageView {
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
    kind: "ready",
    isRefreshing: false,
    payload: {
      requestId: "test",
      fetchedAt: new Date(0).toISOString(),
      providers: [
        {
          providerId: "claude-home",
          displayName: "Home",
          status: "available",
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
    currentProvider: "claude-home",
    currentModel: model,
    definitions: [{ id: "claude", name: "Site Estimate", provider: "claude-home" }],
    now: 100,
    view: claudeSplitView(account, fable),
  });
}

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
])("reads the split ring when %s", (_, account, fable, model, number, usedUp) => {
  const { ring } = fableRing(account, fable, model);
  expect(ring.value).toBe(number);
  expect(ring.exhausted).toBe(usedUp);
  expect(ring.account === null).toBe(account === null);
});

it("names both limits, and when a used-up one is back, in the spoken label", () => {
  expect(fableRing(0, 40).accessibilityLabel).toMatch(
    /account used up, back in 2 days, Fable 40 percent left/,
  );
});
