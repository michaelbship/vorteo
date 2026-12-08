import { expect, it } from "vitest";
import { selectedPresetPresentation } from "./selected-preset-presentation";

it.each([false, true])("uses composer width for the profile caption: narrow=%s", (compactName) => {
  const result = selectedPresetPresentation({
    selectedProfileId: "secondary",
    selectedProfileName: "Codex 2 Astra Medium",
    definitions: [
      { id: "secondary", name: "Codex 2 Astra Medium", nickname: "C2-AM", provider: "codex" },
    ],
    compactName,
    view: { kind: "loading" },
    now: 0,
  });
  expect(result.triggerLabel).toBe(compactName ? "C2-AM" : "Codex 2 Astra Medium");
});

it("names the account when a conversation reports no settings yet", () => {
  const result = selectedPresetPresentation({
    definitions: [],
    currentProvider: "codex-third",
    entries: [{ provider: "codex-third", label: "Codex 3 (Christian)" }],
    view: { kind: "loading" },
    now: 0,
  });
  // Nothing about the model is known yet: the button names the account, never a prompt.
  expect(result.triggerLabel).toBe("C3");
  expect(result.accessibilityLabel).toBe("Current settings: account Codex 3 (Christian)");
});

it.each([false, true])(
  "includes the selected account at either width: narrow=%s",
  (compactName) => {
    const result = selectedPresetPresentation({
      selectedProfileId: "shared",
      selectedProfileName: "Astra + 6.1 Sol Workers",
      currentProvider: "codex-third",
      selected: { name: "Astra + 6.1 Sol Workers", provider: "codex-primary" },
      definitions: [
        {
          id: "shared",
          name: "Astra + 6.1 Sol Workers",
          nickname: "A+S",
          provider: "codex-primary",
        },
      ],
      entries: [
        { provider: "codex-primary", label: "Codex 1" },
        { provider: "codex-third", label: "Codex 3 (Christian)" },
      ],
      compactName,
      view: { kind: "loading" },
      now: 0,
    });
    expect(result.triggerLabel).toBe(compactName ? "C3 A+S" : "C3 Astra + 6.1 Sol Workers");
    expect(result.accessibilityLabel).toContain("account Codex 3 (Christian)");
  },
);

it("uses the profile account when no running provider is supplied", () => {
  const result = selectedPresetPresentation({
    selectedProfileId: "local",
    selected: { name: "Local model", provider: "pi" },
    definitions: [],
    entries: [{ provider: "pi", label: "Pi" }],
    compactName: false,
    view: { kind: "loading" },
    now: 0,
  });
  expect(result.triggerLabel).toBe("Pi Local model");
});

it("resolves the account from the saved definition before picker rows arrive", () => {
  const result = selectedPresetPresentation({
    selectedProfileId: "saved",
    selectedProfileName: "Astra",
    definitions: [{ id: "saved", name: "Astra", provider: "codex-third" }],
    entries: [{ provider: "codex-third", label: "Codex 3 (Christian)" }],
    compactName: false,
    view: { kind: "loading" },
    now: 0,
  });
  expect(result.triggerLabel).toBe("C3 Astra");
});

const conversation = {
  definitions: [],
  currentProvider: "claude-work",
  entries: [{ provider: "claude-work", label: "Work" }],
  view: { kind: "loading" as const },
  now: 0,
};

it("captions a conversation without a profile with its own settings", () => {
  const result = selectedPresetPresentation({
    ...conversation,
    reasoningLabel: "High",
    configuration: { model: "Fable 5.2", mode: "Bypass" },
  });
  expect(result.triggerLabel).toBe("Fable 5.2 · High · Bypass · Work");
  expect(result.accessibilityLabel).toBe(
    "Current settings: model Fable 5.2, reasoning High, permissions Bypass, account Work",
  );
  expect(result.describesConversation).toBe(true);
  expect(result.showRing).toBe(false);
  expect(result.showWarning).toBe(false);
});

it("names a saved profile with the same settings without selecting it", () => {
  const result = selectedPresetPresentation({
    ...conversation,
    reasoningLabel: "High",
    configuration: { model: "Fable 5.2", mode: "Bypass", matchingProfileName: "Fable H" },
  });
  expect(result.triggerLabel).toBe("Fable 5.2 · High · Bypass · Work · matches Fable H");
  expect(result.accessibilityLabel).toBe(
    "Current settings: model Fable 5.2, reasoning High, permissions Bypass, account Work, matches profile Fable H",
  );
});

it("omits the settings a conversation does not report", () => {
  const result = selectedPresetPresentation({
    ...conversation,
    configuration: { model: "Fable 5.2", mode: null },
  });
  expect(result.triggerLabel).toBe("Fable 5.2 · Work");
  expect(result.accessibilityLabel).toBe("Current settings: model Fable 5.2, account Work");
});

it("falls back to the account ID and shortens a numbered Codex account", () => {
  const unknown = selectedPresetPresentation({
    ...conversation,
    entries: [],
    configuration: { model: "claude-fable-5-2", mode: "bypassPermissions" },
  });
  expect(unknown.triggerLabel).toBe("claude-fable-5-2 · bypassPermissions · claude-work");
  const codex = selectedPresetPresentation({
    ...conversation,
    currentProvider: "codex-third",
    entries: [{ provider: "codex-third", label: "Codex 3 (Christian)" }],
    reasoningLabel: "Medium",
    configuration: { model: "Astra" },
  });
  expect(codex.triggerLabel).toBe("Astra · Medium · C3");
  expect(codex.accessibilityLabel).toContain("account Codex 3 (Christian)");
});

it("keeps the empty caption only where there is no conversation", () => {
  const result = selectedPresetPresentation({
    ...conversation,
    currentProvider: undefined,
    configuration: { model: "Fable 5.2" },
  });
  expect(result.triggerLabel).toBe("Choose profile");
  expect(result.accessibilityLabel).toBe("Choose profile");
});

it.each([
  {
    name: "the conversation's recorded model and level",
    input: { reasoningLabel: "High" },
    wide: "Fable 5.2 · High · Bypass · Work",
    narrow: "Fable 5.2 · High",
  },
  {
    name: "a level nothing recorded",
    input: { reasoningLabel: "Medium", reasoningIsDefault: true },
    wide: "Fable 5.2 · Medium (default) · Bypass · Work",
    narrow: "Fable 5.2 · Medium (default)",
  },
  {
    name: "a model and level nothing recorded",
    input: { reasoningLabel: "Medium", reasoningIsDefault: true, modelIsDefault: true },
    wide: "Fable 5.2 (default) · Medium (default) · Bypass · Work",
    narrow: "Fable 5.2 (default) · Medium (default)",
  },
])("leads with the model and level for $name, and keeps only them on a phone", (row) => {
  for (const [compactName, expected] of [
    [false, row.wide],
    [true, row.narrow],
  ] as const) {
    const result = selectedPresetPresentation({
      ...conversation,
      ...row.input,
      compactName,
      configuration: { model: "Fable 5.2", mode: "Bypass" },
    });
    expect(result.triggerLabel).toBe(expected);
    expect(result.accessibilityLabel).not.toContain("Choose profile");
  }
});

it("puts the model and level before a named profile's name", () => {
  const input = {
    ...conversation,
    selectedProfileId: "fable-h",
    selectedProfileName: "Fable H",
    definitions: [{ id: "fable-h", name: "Fable H", nickname: "A-Fab-H", provider: "claude" }],
    compactName: false,
    reasoningLabel: "High",
  };
  const configuration = { model: "Fable 5.2", mode: "Bypass", matchingProfileName: "Fable H" };
  const after = selectedPresetPresentation({ ...input, configuration });
  expect(after.describesConversation).toBe(false);
  expect(after.triggerLabel).toBe("Fable 5.2 · High · Fable H");
  expect(after.accessibilityLabel).toBe(
    "Profile (Fable H, Fable 5.2 · High · Fable H), account Work",
  );
  // On a phone the model and level carry the line.
  expect(
    selectedPresetPresentation({ ...input, configuration, compactName: true }).triggerLabel,
  ).toBe("Fable 5.2 · High");
  // Today's order stays one switch away, for the owner's choice.
  expect(
    selectedPresetPresentation({ ...input, configuration, profileCaption: "profile-first" })
      .triggerLabel,
  ).toBe("Work Fable H · High");
});
