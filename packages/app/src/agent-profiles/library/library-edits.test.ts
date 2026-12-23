import { describe, expect, it } from "vitest";
import {
  profileModels,
  withProfileModels,
  type AgentProfile,
  type ProfileLibrary,
} from "@getpaseo/protocol/agent-profile";
import {
  deleteProfile,
  makeDefault,
  modelChipLabel,
  moveRow,
  removeModelBlocker,
  replaceProfile,
  withoutWorkerLink,
  workerLinks,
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
  it("reorders models and mirrors the new first model for older readers", () => {
    const moved = withProfileModels(planner, moveRow(profileModels(planner), 1, 0));
    expect(profileModels(moved).map((m) => m.model)).toEqual(["astra", "fable-5.2"]);
    expect(moved.provider).toBe("codex");
    expect(moved.model).toBe("astra");
    expect(moved.modeId).toBe("full-access");
  });

  it("ignores a move outside the list", () => {
    expect(moveRow(library.profiles, 0, 5)).toBe(library.profiles);
  });

  it("allows removing any model while keeping at least one model in the profile", () => {
    expect(removeModelBlocker(planner, 0)).toBeUndefined();
    expect(removeModelBlocker(planner, 1)).toBeUndefined();
    expect(removeModelBlocker(fastWorker, 0)).toBeDefined();
  });

  it("replaces a profile and makes another one the default", () => {
    const next = makeDefault(
      replaceProfile(library, { ...planner, name: "Site Planner" }),
      planner.id,
    );
    expect(next.defaultProfileId).toBe(planner.id);
    expect(next.profiles[0]?.name).toBe("Site Planner");
    expect(() => makeDefault(library, "missing")).toThrow();
  });

  it("moves the default to the first remaining profile, then clears the final default", () => {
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

it("removes one worker link and keeps the older single slot in step with the team", () => {
  const lead = { workerProfileIds: ["a", "b"], workerProfileId: "a" };
  expect(workerLinks(lead)).toEqual(["a", "b"]);
  expect(withoutWorkerLink(lead, "a")).toEqual({ workerProfileIds: ["b"], workerProfileId: "b" });
  // The last link leaves an empty team, which the Host reads as no workers.
  expect(withoutWorkerLink({ workerProfileId: "gone" }, "gone")).toEqual({
    workerProfileIds: [],
    workerProfileId: "",
  });
});
