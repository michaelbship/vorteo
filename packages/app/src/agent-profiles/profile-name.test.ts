import { expect, it } from "vitest";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { presentationChoices } from "./presentation-choices";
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

it("shows the unselected profile caption", () => {
  const result = selectedPresetPresentation({
    definitions: [],
    currentProvider: "codex-third",
    entries: [{ provider: "codex-third", label: "Codex 3 (Studio)" }],
    view: { kind: "loading" },
    now: 0,
  });
  expect(result.triggerLabel).toBe("Choose profile");
  expect(result.accessibilityLabel).toBe("Choose profile");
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
        { provider: "codex-third", label: "Codex 3 (Studio)" },
      ],
      compactName,
      view: { kind: "loading" },
      now: 0,
    });
    expect(result.triggerLabel).toBe(compactName ? "C3 A+S" : "C3 Astra + 6.1 Sol Workers");
    expect(result.accessibilityLabel).toContain("account Codex 3 (Studio)");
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
    entries: [{ provider: "codex-third", label: "Codex 3 (Studio)" }],
    compactName: false,
    view: { kind: "loading" },
    now: 0,
  });
  expect(result.triggerLabel).toBe("C3 Astra");
});

it.each([
  [
    undefined,
    "High",
    "Sol · High · C3",
    undefined,
    "Current settings: model Sol, reasoning High, account Codex 3 (Studio)",
  ],
  [
    "previous",
    "High",
    "Sol · High · C3",
    undefined,
    "Current settings: model Sol, reasoning High, account Codex 3 (Studio)",
  ],
  [
    "previous",
    "Low",
    "Sol · Low · L",
    undefined,
    "Profile (Low, Sol · Low · L), account Codex 3 (Studio)",
  ],
  [
    "previous",
    "Low",
    "Sol · Low · Read only · C3",
    "read-only",
    "Current settings: model Sol, reasoning Low, permissions Read only, account Codex 3 (Studio)",
  ],
] as const)(
  "uses the effective conversation settings for %s at %s with caption %s",
  (selectedProfileId, level, caption, currentModeId, accessibilityLabel) => {
    const definitions = [
      { id: "previous", name: "Low", provider: "managed", model: "Sol", thinkingOptionId: "low" },
    ];
    const currentProvider = "managed";
    const settings = presentationChoices({
      selectedProfileId,
      existingConversation: true,
      definitions,
      currentProvider,
      currentModel: "Sol",
      currentThinkingOptionId: level.toLowerCase(),
      currentModeId,
      entries: currentModeId
        ? [
            {
              provider: currentProvider,
              enabled: true,
              status: "ready",
              defaultModeId: "workspace-write",
              modes: [{ id: "read-only", label: "Read only" }],
            },
          ]
        : undefined,
      providers: {},
      accountIndependent: false,
    });
    const result = selectedPresetPresentation({
      ...settings,
      selectedProfileId,
      selectedProfileName: selectedProfileId && "Low",
      currentProvider,
      entries: [{ provider: currentProvider, label: "Codex 3 (Studio)" }],
      definitions,
      view: { kind: "loading" },
      now: 0,
    });
    expect(result.triggerLabel).toBe(caption);
    expect(result.accessibilityLabel).toBe(accessibilityLabel);
  },
);

it.each([
  ["codex-third", "codex", "codex-third", "Current settings: account codex-third"],
  [undefined, undefined, "Choose profile", "Choose profile"],
])(
  "keeps the known account or uses the empty caption",
  (currentProvider, providerLabel, caption, action) => {
    const result = selectedPresetPresentation({
      currentProvider,
      conversation: { providerLabel },
      definitions: [],
      view: { kind: "loading" },
      now: 0,
    });
    expect(result.triggerLabel).toBe(caption);
    expect(result.accessibilityLabel).toBe(action);
  },
);

it("offers to save effective thread settings only when no saved profile matches them", () => {
  const entry: ProviderSnapshotEntry = {
    provider: "claude-secondary",
    enabled: true,
    status: "ready",
    defaultModeId: "plan",
    models: [
      {
        provider: "claude-secondary",
        id: "claude-sonnet",
        label: "Sonnet",
        aliases: ["sonnet"],
        isDefault: true,
        defaultThinkingOptionId: "high",
      },
    ],
  };
  const input: Parameters<typeof presentationChoices>[0] = {
    existingConversation: true,
    currentProvider: "claude-secondary",
    currentModel: "sonnet",
    currentThinkingOptionId: "high",
    currentModeId: "plan",
    accountIndependent: true,
    providers: { "claude-secondary": { extends: "claude" } },
    entries: [entry],
    threadSettings: {
      entry,
      model: "sonnet",
      thinkingOptionId: "high",
      features: [{ id: "speed", value: "standard" }],
    },
    definitions: [],
  };
  const otherProfile = { id: "saved", name: "Review", provider: "claude" };
  expect(presentationChoices({ ...input, definitions: [otherProfile] }).saveSeed).toBeUndefined();

  const seed = {
    provider: "claude-secondary",
    modelId: "claude-sonnet",
    thinkingOptionId: "high",
    modeId: "plan",
  };
  for (const profile of [
    { ...otherProfile, modeId: "default" },
    { ...otherProfile, featureValues: { speed: "fast" } },
  ]) {
    expect(presentationChoices({ ...input, definitions: [profile] }).saveSeed).toEqual(seed);
  }

  for (const features of [undefined, []]) {
    expect(
      presentationChoices({
        ...input,
        definitions: [{ ...otherProfile, featureValues: { speed: "standard" } }],
        threadSettings: { ...input.threadSettings, features },
      }).saveSeed,
    ).toBeUndefined();
  }
});

it.each([
  {
    provider: "codex",
    reasoning: "default",
    currentModeId: "plan",
    modes: [{ id: "plan", label: "Plan" }],
  },
  {
    provider: "claude",
    reasoning: "default",
    currentModeId: "plan",
    modes: [{ id: "plan", label: "Plan" }],
  },
  { provider: "pi", reasoning: undefined, currentModeId: null, modes: [] },
])(
  "recognizes equivalent defaults for $provider",
  ({ provider, reasoning, currentModeId, modes }) => {
    const entry: ProviderSnapshotEntry = {
      provider,
      enabled: true,
      status: "ready",
      defaultModeId: currentModeId,
      modes,
      models: [{ provider, id: "model", label: "Model", defaultThinkingOptionId: "medium" }],
    };
    const input: Parameters<typeof presentationChoices>[0] = {
      existingConversation: true,
      currentProvider: provider,
      currentModel: "model",
      currentThinkingOptionId: "medium",
      currentModeId,
      accountIndependent: false,
      providers: {},
      entries: [entry],
      threadSettings: { entry, model: "model", thinkingOptionId: "medium", features: [] },
      definitions: [{ id: "saved", name: "Review", provider, thinkingOptionId: reasoning }],
    };
    expect(presentationChoices(input).saveSeed).toBeUndefined();
  },
);

it.each([
  ["same effective defaults", "medium", true, false],
  ["known reasoning drift", "high", true, true],
  ["unknown profile defaults", "high", false, false],
] as const)(
  "uses the linked profile caption and save availability for %s",
  (_scenario, currentThinkingOptionId, catalogKnown, canSave) => {
    const definition = { id: "linked", name: "Review", provider: "codex" };
    const entry: ProviderSnapshotEntry = {
      provider: "codex",
      enabled: true,
      status: catalogKnown ? "ready" : "loading",
      defaultModeId: "default",
      models: [
        {
          provider: "codex",
          id: "model",
          label: "Model",
          isDefault: true,
          defaultThinkingOptionId: "medium",
        },
      ],
    };
    const settings = presentationChoices({
      existingConversation: true,
      selectedProfileId: definition.id,
      definitions: [definition],
      entries: [entry],
      threadSettings: {
        entry,
        model: "model",
        thinkingOptionId: currentThinkingOptionId,
        configuredThinkingOptionId: currentThinkingOptionId,
        features: [],
      },
      currentProvider: "codex",
      currentModel: "model",
      currentModeId: "default",
      currentThinkingOptionId,
      accountIndependent: false,
      providers: {},
    });

    const caption = selectedPresetPresentation({
      ...settings,
      selectedProfileId: definition.id,
      selectedProfileName: definition.name,
      currentProvider: "codex",
      definitions: [definition],
      view: { kind: "loading" },
      now: 0,
    });
    expect(caption.accessibilityLabel).toMatch(canSave ? /^Current settings:/ : /^Profile/);
    expect(Boolean(settings.saveSeed)).toBe(canSave);
  },
);

const piCatalog: ProviderSnapshotEntry = {
  provider: "pi",
  enabled: true,
  status: "ready",
  modes: [],
  models: [{ provider: "pi", id: "model", label: "Model", defaultThinkingOptionId: "medium" }],
};

it.each([
  ["unknown", "loading", "medium", false],
  ["match", "ready", "medium", false],
  ["differs", "ready", "high", true],
  ["unknown", "error", "medium", false],
  ["unknown", "unavailable", "medium", false],
] as const)(
  "handles %s profile comparison with a %s catalog",
  (_match, status, thinkingOptionId, canSave) => {
    const entry = { ...piCatalog, status };
    const settings = presentationChoices({
      existingConversation: true,
      definitions: [{ id: "saved", name: "Review", provider: "pi", thinkingOptionId }],
      currentProvider: "pi",
      currentModel: "model",
      currentThinkingOptionId: "medium",
      threadSettings: { entry, model: "model", thinkingOptionId: "medium", features: [] },
      accountIndependent: false,
      providers: {},
      entries: [entry],
    });

    expect(Boolean(settings.saveSeed)).toBe(canSave);
  },
);

it("can save fully reported settings while the catalog loads when no profile could match", () => {
  const entry: ProviderSnapshotEntry = { provider: "codex", enabled: true, status: "loading" };
  const input: Parameters<typeof presentationChoices>[0] = {
    existingConversation: true,
    definitions: [],
    entries: undefined,
    currentProvider: "codex",
    currentModel: "model",
    currentModeId: "plan",
    currentThinkingOptionId: "high",
    threadSettings: { entry, model: "model", thinkingOptionId: "high", features: [] },
    accountIndependent: false,
    providers: {},
  };
  expect(presentationChoices(input).saveSeed?.modeId).toBe("plan");
  expect(
    presentationChoices({
      ...input,
      definitions: [{ id: "different", name: "Execute", provider: "codex", modeId: "default" }],
    }).saveSeed?.modeId,
  ).toBe("plan");
});

it("uses Codex's current speed setting to match a legacy fast feature pin", () => {
  const entry: ProviderSnapshotEntry = {
    ...piCatalog,
    provider: "codex",
    modes: [{ id: "plan", label: "Plan" }],
    defaultModeId: "plan",
  };
  const settings = presentationChoices({
    existingConversation: true,
    definitions: [
      { id: "saved", name: "Review", provider: "codex", featureValues: { fast_mode: true } },
    ],
    currentProvider: "codex",
    currentModel: "model",
    currentModeId: "plan",
    currentThinkingOptionId: "medium",
    threadSettings: {
      entry,
      model: "model",
      thinkingOptionId: "medium",
      features: [
        {
          id: "service_tier",
          value: "priority",
          options: [
            { id: "default", label: "Normal" },
            { id: "priority", label: "Fast" },
          ],
        },
      ],
    },
    accountIndependent: false,
    providers: {},
    entries: [entry],
  });
  expect(settings.saveSeed).toBeUndefined();
});

it.each([
  ["a running model missing from the catalog", "new-model", "plan"],
  ["a missing reported permission mode", "model", null],
] as const)("keeps the linked caption and withholds Save for %s", (_case, model, modeId) => {
  const entry: ProviderSnapshotEntry = {
    ...piCatalog,
    provider: "claude",
    modes: [{ id: "plan", label: "Plan" }],
    defaultModeId: "plan",
  };
  const settings = presentationChoices({
    existingConversation: true,
    selectedProfileId: "saved",
    definitions: [{ id: "saved", name: "Review", provider: "claude", thinkingOptionId: "high" }],
    currentProvider: "claude",
    currentModel: model,
    currentModeId: modeId,
    currentThinkingOptionId: "high",
    threadSettings: { entry, model, thinkingOptionId: "high", features: [] },
    accountIndependent: false,
    providers: {},
    entries: [entry],
  });
  expect(settings.conversation).toBeUndefined();
  expect(settings.saveSeed).toBeUndefined();
});

it.each([
  ["a stored launch copy after a model default changes", "old-model", "old-model", null, false],
  ["an inherited model after a model default changes", "old-model", null, null, false],
  ["a change from inherited reasoning", "new-model", null, "high", true],
  ["a reasoning change after the model default moves", "old-model", "old-model", "high", true],
] as const)(
  "keeps the linked profile behavior for %s",
  (_scenario, model, configuredModel, configuredThinkingOptionId, canSave) => {
    const profile = { id: "default", name: "Review", provider: "codex" };
    const entry: ProviderSnapshotEntry = {
      provider: "codex",
      status: "ready",
      enabled: true,
      defaultModeId: "plan",
      modes: [{ id: "plan", label: "Plan" }],
      models: [
        {
          provider: "codex",
          id: "old-model",
          label: "Previous model",
          defaultThinkingOptionId: "high",
        },
        {
          provider: "codex",
          id: "new-model",
          label: "Default model",
          isDefault: true,
          defaultThinkingOptionId: "medium",
        },
      ],
    };
    const input: Parameters<typeof presentationChoices>[0] = {
      existingConversation: true,
      definitions: [profile],
      currentProvider: "codex",
      currentModel: model,
      currentModeId: "plan",
      currentThinkingOptionId: "high",
      threadSettings: {
        entry,
        model,
        thinkingOptionId: "high",
        configuredModel,
        configuredThinkingOptionId,
        features: [],
      },
      entries: [entry],
      providers: {},
      accountIndependent: false,
    };
    const linked = presentationChoices({ ...input, selectedProfileId: profile.id });
    expect(Boolean(linked.conversation)).toBe(canSave);
    expect(Boolean(linked.saveSeed)).toBe(canSave);
    // The library still compares by today's defaults when there is no explicit profile link.
    expect(presentationChoices(input).saveSeed?.modelId).toBe(model);
  },
);

it.each([
  ["retired model", { model: "retired-model", featureValues: { unknown: true } }],
  ["unsupported reasoning", { thinkingOptionId: "ultra" }],
] as const)("allows Save when a ready catalog rules out a profile with a %s", (_reason, saved) => {
  const entry: ProviderSnapshotEntry = {
    ...piCatalog,
    models: [
      {
        provider: "pi",
        id: "model",
        label: "Model",
        defaultThinkingOptionId: "medium",
        thinkingOptions: [
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium" },
        ],
      },
    ],
  };
  const settings = presentationChoices({
    existingConversation: true,
    definitions: [{ id: "old", name: "Old", provider: "pi", ...saved }],
    currentProvider: "pi",
    currentModel: "model",
    currentThinkingOptionId: "medium",
    threadSettings: { entry, model: "model", thinkingOptionId: "medium", features: [] },
    accountIndependent: false,
    providers: {},
    entries: [entry],
  });
  expect(settings.saveSeed?.modelId).toBe("model");
});

it.each([
  ["claude-opus-4-1-20250805", "Opus 4.1"],
  ["claude-3-5-sonnet-20241022", "Sonnet 3.5"],
  ["claude-haiku-5-5", "Haiku 5.5"],
  ["gpt-5.1-codex-max", "GPT-5.1 Codex Max"],
  ["gpt-5.2", "GPT-5.2"],
  ["unfamiliar-model-v2", "unfamiliar-model-v2"],
])("shortens unlisted model id %s to %s in running conversation captions", (model, label) => {
  const settings = presentationChoices({
    existingConversation: true,
    definitions: [],
    entries: [{ provider: "claude-work", enabled: true, status: "ready", models: [] }],
    currentProvider: "claude-work",
    currentModel: model,
    providers: {},
    accountIndependent: false,
  });
  expect(settings.conversation?.modelLabel).toBe(label);
  expect(settings.runningModelLabel).toBe(label);
});

it.each([
  {
    name: "recorded model and level",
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
])("leads with model and level for $name, keeping only them on a phone", (row) => {
  for (const [compactName, expected] of [
    [false, row.wide],
    [true, row.narrow],
  ] as const) {
    const result = selectedPresetPresentation({
      currentProvider: "claude-work",
      entries: [{ provider: "claude-work", label: "Work" }],
      definitions: [],
      view: { kind: "loading" },
      now: 0,
      compactName,
      ...row.input,
      conversation: { modelLabel: "Fable 5.2", modeLabel: "Bypass" },
    });
    expect(result.triggerLabel).toBe(expected);
    expect(result.accessibilityLabel).not.toContain("Choose profile");
  }
});

it("leads with model and level for a matched profile and keeps profile-first one switch away", () => {
  const base = {
    selectedProfileId: "fable-h",
    selectedProfileName: "Fable H",
    currentProvider: "claude-work",
    entries: [{ provider: "claude-work", label: "Work" }],
    definitions: [{ id: "fable-h", name: "Fable H", provider: "claude-work" }],
    view: { kind: "loading" as const },
    now: 0,
    compactName: false,
    reasoningLabel: "High",
    runningModelLabel: "Fable 5.2",
  };
  const modelFirst = selectedPresetPresentation(base);
  expect(modelFirst.triggerLabel).toBe("Fable 5.2 · High · Fable H");
  expect(modelFirst.accessibilityLabel).toBe(
    "Profile (Fable H, Fable 5.2 · High · Fable H), account Work",
  );
  expect(selectedPresetPresentation({ ...base, compactName: true }).triggerLabel).toBe(
    "Fable 5.2 · High",
  );
  expect(
    selectedPresetPresentation({ ...base, profileCaption: "profile-first" }).triggerLabel,
  ).toBe("Work Fable H · High");
});

it("names a matching saved profile without attaching it when settings match", () => {
  const entry: ProviderSnapshotEntry = {
    provider: "claude-work",
    enabled: true,
    status: "ready",
    defaultModeId: "plan",
    modes: [{ id: "plan", label: "Plan" }],
    models: [
      {
        provider: "claude-work",
        id: "claude-sonnet",
        label: "Sonnet",
        defaultThinkingOptionId: "high",
      },
    ],
  };
  const settings = presentationChoices({
    existingConversation: true,
    currentProvider: "claude-work",
    currentModel: "claude-sonnet",
    currentThinkingOptionId: "high",
    currentModeId: "plan",
    accountIndependent: true,
    providers: { "claude-work": { extends: "claude" } },
    entries: [entry],
    threadSettings: { entry, model: "claude-sonnet", thinkingOptionId: "high", features: [] },
    definitions: [{ id: "saved", name: "Review", provider: "claude" }],
  });
  expect(settings.saveSeed).toBeUndefined();
  expect(settings.conversation?.matchingProfileName).toBe("Review");
  const result = selectedPresetPresentation({
    ...settings,
    currentProvider: "claude-work",
    entries: [{ provider: "claude-work", label: "Work" }],
    definitions: [{ id: "saved", name: "Review", provider: "claude" }],
    view: { kind: "loading" },
    now: 0,
    compactName: false,
  });
  expect(result.triggerLabel).toBe("Sonnet · High · Plan · Work · matches Review");
  expect(result.accessibilityLabel).toBe(
    "Current settings: model Sonnet, reasoning High, permissions Plan, account Work, matches profile Review",
  );
});
