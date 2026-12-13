import { describe, expect, it } from "vitest";
import {
  profileModels,
  type AgentProfile,
  type ProfileLibrary,
} from "@getpaseo/protocol/agent-profile";
import {
  addModel,
  addModelChoices,
  createProfile,
  deleteProfile,
  groupProfiles,
  makeDefault,
  modelChipLabel,
  modelFromProfile,
  moveModel,
  removeModel,
  removeModelBlocker,
  replaceProfile,
  updateModel,
  updateProfileFields,
  applySubEditorSave,
} from "./library-edits";

const planner: AgentProfile = {
  id: "shared-profile/claude/planner",
  name: "Planner",
  provider: "claude",
  model: "fable-5.2",
  thinkingOptionId: "high",
  profileVersion: 2,
  models: [
    {
      provider: "claude",
      model: "fable-5.2",
      modeId: "bypassPermissions",
      thinkingOptionId: "high",
    },
    { provider: "codex", model: "astra", modeId: "full-access", thinkingOptionId: "max" },
  ],
};
const fastWorker: AgentProfile = {
  id: "shared-profile/codex/fast-worker",
  name: "Fast worker",
  provider: "codex",
  model: "sol",
  thinkingOptionId: "high",
};
const library: ProfileLibrary = {
  version: 2,
  profiles: [planner, fastWorker],
  defaultProfileId: "shared-profile/codex/fast-worker",
  aliases: {},
};

describe("profile library edits", () => {
  it("splits one list into multi-model and single-model profiles", () => {
    const groups = groupProfiles(library);
    expect(groups.multiModel.map((p) => p.id)).toEqual([planner.id]);
    expect(groups.singleModel.map((p) => p.id)).toEqual([fastWorker.id]);
  });

  it("reorders models and mirrors the new first model for older readers", () => {
    const moved = moveModel(planner, 1, 0);
    expect(profileModels(moved).map((m) => m.model)).toEqual(["astra", "fable-5.2"]);
    expect(moved.provider).toBe("codex");
    expect(moved.model).toBe("astra");
    expect(moved.modeId).toBe("full-access");
  });

  it("ignores a move outside the list", () => {
    expect(moveModel(planner, 0, 5)).toBe(planner);
  });

  it("adds a model from scratch or copied from another profile", () => {
    const added = addModel(planner, modelFromProfile(fastWorker));
    expect(profileModels(added).at(-1)).toEqual({
      provider: "codex",
      model: "sol",
      thinkingOptionId: "high",
    });
    expect(profileModels(added)).toHaveLength(3);
  });

  it("keeps the last model from the provider the id names", () => {
    expect(removeModelBlocker(planner, 0)).toMatch(/keeps at least one claude model/);
    expect(() => removeModel(planner, 0)).toThrow();
    expect(removeModelBlocker(planner, 1)).toBeUndefined();
    expect(removeModelBlocker(planner, 0, "Claude")).toBe(
      "This profile was made for Claude, so it keeps at least one Claude model.",
    );
    expect(profileModels(removeModel(planner, 1))).toHaveLength(1);
  });

  it("never removes a profile's only model", () => {
    expect(removeModelBlocker(fastWorker, 0)).toBe("A profile needs at least one model.");
  });

  it("clears permissions and speed when a model's provider or model changes", () => {
    const changed = updateModel(planner, 1, { model: "astra-mini" });
    expect(profileModels(changed)[1]).toEqual({ provider: "codex", model: "astra-mini" });
    const speed = updateModel(planner, 1, { thinkingOptionId: "low" });
    expect(profileModels(speed)[1]).toMatchObject({
      modeId: "full-access",
      thinkingOptionId: "low",
    });
  });

  it("edits whole-profile fields and refuses an empty name", () => {
    const renamed = updateProfileFields(planner, {
      name: "Architect",
      instructions: "Think first.",
    });
    expect(renamed).toMatchObject({ name: "Architect", instructions: "Think first." });
    expect(() => updateProfileFields(planner, { name: "  " })).toThrow();
    const cleared = updateProfileFields(renamed, { instructions: undefined });
    expect("instructions" in cleared).toBe(false);
  });

  it("replaces a profile and makes another one the default", () => {
    const next = makeDefault(replaceProfile(library, moveModel(planner, 1, 0)), planner.id);
    expect(next.defaultProfileId).toBe(planner.id);
    expect(next.profiles[0]?.model).toBe("astra");
    expect(() => makeDefault(library, "missing")).toThrow();
  });

  it("creates a profile only with its own provider's model, and deletes back to an empty list", () => {
    const value = { name: "Reviewer", provider: "codex", model: "sol" };
    const created = createProfile(library, "codex", "reviewer", value as never);
    expect(profileModels(findIn(created.library, created.id))).toEqual([
      { provider: "codex", model: "sol" },
    ]);
    expect(() =>
      createProfile(library, "claude", "reviewer", { ...value, provider: "codex" } as never),
    ).toThrow(/for claude/);
    // Deleting the default makes the first remaining profile the default; the last leaves none.
    const withoutDefault = deleteProfile(library, fastWorker.id);
    expect(withoutDefault.defaultProfileId).toBe(planner.id);
    const empty = deleteProfile(withoutDefault, planner.id);
    expect(empty.profiles).toEqual([]);
    expect(empty.defaultProfileId).toBeNull();
  });

  it("labels a model chip with its speed", () => {
    expect(
      modelChipLabel({ provider: "claude", model: "fable-5.2", thinkingOptionId: "high" }),
    ).toBe("fable-5.2 · high");
    expect(modelChipLabel({ provider: "claude" }, { model: "Fable 5.2", speed: "High" })).toBe(
      "Fable 5.2 · High",
    );
  });
});

describe("Add a model choices", () => {
  const types: Record<string, string> = {
    "claude-work": "claude",
    "claude-home": "claude",
    "codex-work": "codex",
    "gateway-account-studio": "claude",
  };
  it("offers one choice per provider type, and each gateway by its own name", () => {
    expect(
      addModelChoices(
        [
          { provider: "claude-work", label: "Work" },
          { provider: "claude-home", label: "Home" },
          { provider: "codex-work", label: "Codex" },
          { provider: "gateway-account-studio", label: "Studio" },
          { provider: "claude-old", label: "Old", status: "unavailable" },
        ],
        (provider) => types[provider] ?? provider,
        (provider) => provider.startsWith("gateway-account-"),
      ),
    ).toEqual([
      { provider: "claude", label: "New Claude model" },
      { provider: "codex", label: "New Codex model" },
      { provider: "gateway-account-studio", label: "New Studio model" },
    ]);
  });
});

describe('"Edit details" saves (S9)', () => {
  // What the reused profile page hands back: the edited name, and its model section as shown,
  // whose Provider picker lists account ids.
  const fromPage = {
    ...planner,
    name: "Planner (renamed)",
    provider: "claude-work",
    model: "fable-5.2",
    modeId: "default",
    thinkingOptionId: "",
  };

  it("changes only the profile-wide fields, never model 1 or an account id", () => {
    const saved = applySubEditorSave(planner, { kind: "details" }, 0, fromPage as never);
    expect(saved.name).toBe("Planner (renamed)");
    expect(profileModels(saved)).toEqual(profileModels(planner));
    expect(JSON.stringify(saved)).not.toContain("claude-work");
  });

  it("a model's own page still changes that model", () => {
    const saved = applySubEditorSave(planner, { kind: "model", index: 1 }, 1, {
      ...fromPage,
      provider: "codex",
      model: "astra",
      modeId: "full-access",
      thinkingOptionId: "low",
    } as never);
    expect(profileModels(saved)[1]).toMatchObject({ provider: "codex", thinkingOptionId: "low" });
    expect(profileModels(saved)[0]).toEqual(profileModels(planner)[0]);
  });
});

describe('"Edit details" saves only what the owner changed (S9, real form shape)', () => {
  // What the real profile page hands back for Planner when the owner changes only the name: the
  // form fills every profile-wide field with its own default.
  const realPage = {
    name: "Planner (renamed)",
    nickname: "",
    provider: "claude",
    model: "fable-5.2",
    modeId: "bypassPermissions",
    thinkingOptionId: "high",
    instructions: "",
    excludedEnvironments: [],
    workerProfileId: "",
    workerAccount: undefined,
    maxWorkers: 2,
    uncappedWorkers: false,
  };

  it("writes the new name and nothing else: no default is pinned where the profile had none", () => {
    const saved = applySubEditorSave(planner, { kind: "details" }, 0, realPage as never);
    expect(JSON.stringify(saved)).toBe(JSON.stringify({ ...planner, name: "Planner (renamed)" }));
  });

  it("removes a field the owner cleared", () => {
    const withNotes = { ...planner, notes: "vague problems" };
    const saved = applySubEditorSave(withNotes, { kind: "details" }, 0, {
      ...realPage,
      name: "Planner",
    } as never);
    expect(saved).not.toHaveProperty("notes");
    expect(JSON.stringify(saved)).toBe(JSON.stringify(planner));
  });
});

function findIn(list: ProfileLibrary, id: string): AgentProfile {
  const found = list.profiles.find((profile) => profile.id === id);
  if (!found) throw new Error(`missing ${id}`);
  return found;
}
