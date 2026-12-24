import { describe, expect, it } from "vitest";
import {
  AgentProfileSchema,
  ProfileLibrarySchema,
  profileModelSelection,
  profileModels,
  withProfileModels,
} from "./agent-profile.js";
import {
  isLibraryOnlyProfile,
  migrateToProfileLibrary,
  reconcileProfileLibrary,
  resolveProfileReference,
  UNIVERSAL_PROFILE_PROVIDER_SCOPE,
} from "./profile-library-migration.js";
import {
  accounts,
  localProfiles,
  oldThreadReferences,
  perProviderPreferences,
} from "../tests/fixtures/profile-library-migration.js";

function migrate() {
  return migrateToProfileLibrary({
    agentProfiles: localProfiles,
    sharedProviderPreferences: perProviderPreferences,
    providers: accounts,
  });
}

describe("migrateToProfileLibrary", () => {
  it("makes one list and keeps every id", () => {
    const { library } = migrate();
    expect(ProfileLibrarySchema.parse(library)).toEqual(library);
    expect(library.profiles.map((profile) => profile.id)).toEqual([
      "shared-profile/claude/planner",
      "shared-profile/claude/fast-worker",
      "shared-profile/codex/coder",
      "shared-profile/opencode/scratch",
      "review-bot",
    ]);
  });

  it("keeps model, effort, permissions, speed, instructions, skills and workers", () => {
    const planner = migrate().library.profiles[0];
    expect(profileModels(planner)).toEqual([
      { provider: "claude", model: "claude-opus-5-5", modeId: "plan", thinkingOptionId: "high" },
    ]);
    expect(planner).toMatchObject({
      name: "Planner",
      instructions: "Plan before you build.",
      skillPolicy: { mode: "selected", skills: ["writing-plans"] },
      maxWorkers: 3,
      workerProfileIds: ["shared-profile/claude/fast-worker", "shared-profile/codex/coder"],
    });
    const coder = migrate().library.profiles[2];
    expect(profileModels(coder)[0]).toEqual({
      provider: "codex",
      model: "gpt-6.2-sol",
      modeId: "auto",
      thinkingOptionId: "medium",
      featureValues: { serviceTier: "fast" },
    });
    expect(coder.uncappedWorkers).toBe(true);
  });

  it("leaves a profile that named no model inheriting one", () => {
    const scratch = migrate().library.profiles[3];
    expect(profileModelSelection(scratch)).toBe("inherit");
    expect(scratch.model).toBeUndefined();
    expect(profileModelSelection(migrate().library.profiles[0])).toBe("exact");
  });

  it("stays readable by version 1 readers", () => {
    for (const profile of migrate().library.profiles) {
      const old = AgentProfileSchema.parse(profile);
      const [first] = profileModels(profile);
      expect({ provider: old.provider, model: old.model, modeId: old.modeId }).toEqual({
        provider: first.provider,
        model: first.model,
        modeId: first.modeId,
      });
    }
  });

  it("resolves every reference old threads and callers recorded", () => {
    const { library } = migrate();
    const resolve = (reference: string) =>
      resolveProfileReference(library, reference, accounts)?.id;
    expect(resolve(oldThreadReferences.accountQualified)).toBe("shared-profile/claude/planner");
    expect(resolve(oldThreadReferences.legacyBinding)).toBe("shared-profile/claude/planner");
    expect(resolve(oldThreadReferences.renamedWorkflow)).toBe("shared-profile/codex/coder");
    expect(resolve(oldThreadReferences.local)).toBe("review-bot");
    expect(resolve("shared-profile/claude/missing")).toBeUndefined();
    expect(library.profiles[0].legacyIds).toEqual(["planner-on-work-account"]);
  });

  it("chooses one default and reports when only list order decided it", () => {
    const result = migrate();
    expect(result.library.defaultProfileId).toBe("shared-profile/claude/planner");
    expect(result.library.profiles.filter((profile) => profile.isDefault)).toHaveLength(1);
    expect(result.issues).toContainEqual({
      profileId: "shared-profile/claude/planner",
      reason: "default-chosen-by-order",
    });
  });

  it("prefers the owner's default provider over list order", () => {
    const { library, issues } = migrateToProfileLibrary({
      sharedProviderPreferences: { ...perProviderPreferences, defaultProvider: "codex" },
      providers: accounts,
    });
    expect(library.defaultProfileId).toBe("shared-profile/codex/coder");
    expect(issues.some((issue) => issue.reason === "default-chosen-by-order")).toBe(false);
  });

  it("starts empty on a fresh installation", () => {
    expect(migrateToProfileLibrary({})).toEqual({
      library: { version: 2, profiles: [], defaultProfileId: null, aliases: {} },
      issues: [],
    });
  });

  it("migrates a fresh installation with one connected account and one profile", () => {
    const { library, issues } = migrateToProfileLibrary({
      agentProfiles: [{ id: "only", name: "Only", provider: "claude" }],
    });
    expect(library.defaultProfileId).toBe("only");
    expect(profileModelSelection(library.profiles[0])).toBe("inherit");
    expect(issues).toEqual([]);
  });

  it("does not change its input", () => {
    const before = structuredClone({ localProfiles, perProviderPreferences });
    migrate();
    expect({ localProfiles, perProviderPreferences }).toEqual(before);
  });

  it("reports what would not migrate cleanly", () => {
    const { issues } = migrateToProfileLibrary({
      agentProfiles: [
        { id: "a", name: "Same", provider: "claude", workerProfileId: "gone" },
        { id: "b", name: "Same", provider: "codex" },
        { id: "a", name: "Copy", provider: "codex" },
      ],
      sharedProviderPreferences: {
        ...perProviderPreferences,
        legacyProfiles: {
          pinned: {
            provider: "claude-work",
            providerType: "claude",
            workflowId: "planner",
            model: "claude-sonnet-5-5",
          },
        },
      },
      providers: accounts,
    });
    expect(issues).toEqual(
      expect.arrayContaining([
        { profileId: "pinned", reason: "legacy-override-dropped" },
        { profileId: "a", reason: "duplicate-id" },
        { profileId: "a", reason: "unresolved-worker" },
        { profileId: "a", reason: "duplicate-name" },
        { profileId: "b", reason: "duplicate-name" },
      ]),
    );
  });

  it("skips local profiles that installation-managed preferences already hide", () => {
    const { library, issues } = migrateToProfileLibrary({
      agentProfiles: localProfiles,
      sharedProviderPreferences: {
        ...perProviderPreferences,
        installation: {
          installationId: "00000000-0000-4000-8000-000000000000",
          environment: "host",
          serverId: "host",
          revision: 1,
        },
      },
      providers: accounts,
    });
    expect(library.profiles.some((profile) => profile.id === "review-bot")).toBe(false);
    expect(issues).toContainEqual({ profileId: "review-bot", reason: "hidden-by-installation" });
  });
});

describe("multi-model profiles", () => {
  it("keeps permissions and speed per model and mirrors the first for old readers", () => {
    const profile = withProfileModels({ id: "p", name: "Planner", provider: "claude" }, [
      { provider: "claude", model: "claude-opus-5-5", modeId: "plan" },
      {
        provider: "codex",
        model: "gpt-6.2-sol",
        modeId: "auto",
        featureValues: { serviceTier: "fast" },
      },
    ]);
    expect(profileModelSelection(profile)).toBe("ordered");
    expect(profile).toMatchObject({
      profileVersion: 2,
      provider: "claude",
      model: "claude-opus-5-5",
      modeId: "plan",
    });
    expect(profile.featureValues).toBeUndefined();
    expect(AgentProfileSchema.parse(profile).models).toHaveLength(2);
  });
});

describe("reconcileProfileLibrary", () => {
  it("keeps extra models, order and default while older writers' edits win", () => {
    const stored = migrate().library;
    stored.profiles[2] = withProfileModels(stored.profiles[2], [
      ...profileModels(stored.profiles[2]),
      { provider: "claude", model: "claude-opus-5-5" },
    ]);
    stored.defaultProfileId = "shared-profile/codex/coder";
    const edited = structuredClone(perProviderPreferences);
    edited.providers.codex.workflows[0].name = "Coder 2";
    edited.providers.claude.workflows.splice(1, 1);
    const { library, issues } = reconcileProfileLibrary(stored, {
      agentProfiles: localProfiles,
      sharedProviderPreferences: edited,
      providers: accounts,
    });
    const coder = library.profiles.find((profile) => profile.id === "shared-profile/codex/coder");
    expect(coder?.name).toBe("Coder 2");
    expect(coder && profileModels(coder).map((entry) => entry.model)).toEqual([
      "gpt-6.2-sol",
      "claude-opus-5-5",
    ]);
    expect(library.profiles.some((profile) => profile.id.endsWith("fast-worker"))).toBe(false);
    expect(library.defaultProfileId).toBe("shared-profile/codex/coder");
    expect(library.profiles.filter((profile) => profile.isDefault)).toHaveLength(1);
    expect(issues.some((issue) => issue.reason === "default-chosen-by-order")).toBe(false);
  });

  it("an older writer choosing a model the profile already lists swaps it into place: nothing doubled or lost", () => {
    const stored = migrate().library;
    const plannerId = "shared-profile/claude/planner";
    const index = stored.profiles.findIndex((profile) => profile.id === plannerId);
    stored.profiles[index] = withProfileModels(stored.profiles[index], [
      ...profileModels(stored.profiles[index]),
      { provider: "claude", model: "claude-sonnet-5-5" },
    ]);
    const edited = structuredClone(perProviderPreferences);
    const workflow = edited.providers.claude.workflows.find((item) => item.id === "planner");
    if (!workflow) throw new Error("missing planner");
    workflow.model = "claude-sonnet-5-5";
    workflow.thinkingOptionId = "low";
    const { library } = reconcileProfileLibrary(stored, {
      agentProfiles: localProfiles,
      sharedProviderPreferences: edited,
      providers: accounts,
    });
    const planner = library.profiles.find((profile) => profile.id === plannerId);
    expect(planner && profileModels(planner).map((entry) => entry.model)).toEqual([
      "claude-sonnet-5-5",
      "claude-opus-5-5",
    ]);
    expect(planner && profileModels(planner)[0]?.thinkingOptionId).toBe("low");
  });

  it("carries a profile merged into another by an older writer: its further models and id move there", () => {
    const stored = migrate().library;
    const fastId = "shared-profile/claude/fast-worker";
    const index = stored.profiles.findIndex((profile) => profile.id === fastId);
    stored.profiles[index] = withProfileModels(stored.profiles[index], [
      ...profileModels(stored.profiles[index]),
      { provider: "codex", model: "gpt-6.2-sol" },
    ]);
    // An older coordinator consolidated Fast worker into Planner and recorded the alias.
    const merged = structuredClone(perProviderPreferences);
    merged.providers.claude.workflows = merged.providers.claude.workflows.filter(
      (workflow) => workflow.id !== "fast-worker",
    );
    merged.workflowAliases = { claude: { "fast-worker": "planner" } };
    // An earlier id the list recorded for Fast worker.
    stored.aliases["earlier-fast-worker"] = fastId;
    const { library, issues } = reconcileProfileLibrary(stored, {
      agentProfiles: localProfiles,
      sharedProviderPreferences: merged,
      providers: accounts,
    });
    const planner = library.profiles.find(
      (profile) => profile.id === "shared-profile/claude/planner",
    );
    expect(planner && profileModels(planner).map((entry) => entry.model)).toContain("gpt-6.2-sol");
    expect(planner?.legacyIds).toContain(fastId);
    expect(resolveProfileReference(library, fastId)?.id).toBe("shared-profile/claude/planner");
    expect(resolveProfileReference(library, "earlier-fast-worker")?.id).toBe(
      "shared-profile/claude/planner",
    );
    expect(issues).toContainEqual({ profileId: fastId, reason: "merged-into-alias" });
  });

  it("keeps profile and model fields a later build stored, so a rollback loses nothing", () => {
    const stored = migrate().library;
    stored.profiles[0] = withProfileModels({ ...stored.profiles[0], futureField: 1 }, [
      { ...profileModels(stored.profiles[0])[0], futureEntryField: 1 },
    ]);
    const { library } = reconcileProfileLibrary(stored, {
      agentProfiles: localProfiles,
      sharedProviderPreferences: perProviderPreferences,
      providers: accounts,
    });
    expect(library.profiles[0]).toMatchObject({ futureField: 1 });
    expect(profileModels(library.profiles[0])[0]).toMatchObject({ futureEntryField: 1 });
  });

  it("is the first migration when nothing is stored", () => {
    expect(
      reconcileProfileLibrary(null, { sharedProviderPreferences: perProviderPreferences }),
    ).toEqual(migrateToProfileLibrary({ sharedProviderPreferences: perProviderPreferences }));
  });

  it("preserves provider-neutral and moved library-only profiles and their default across older-writer reconciles", () => {
    const stored = migrate().library;
    // Move Planner wholly off Claude onto Codex, and add a gateway-only universal profile.
    stored.profiles[0] = withProfileModels(stored.profiles[0], [
      { provider: "codex", model: "gpt-6.2-sol", modeId: "auto" },
    ]);
    const gatewayProfile = withProfileModels(
      {
        id: `shared-profile/${UNIVERSAL_PROFILE_PROVIDER_SCOPE}/site-estimator`,
        name: "Site Estimator",
        provider: "litellm-account-openrouter",
      },
      [{ provider: "litellm-account-openrouter", model: "deepseek-r1" }],
    );
    stored.profiles.push(gatewayProfile);
    stored.defaultProfileId = gatewayProfile.id;

    expect(isLibraryOnlyProfile(stored.profiles[0])).toBe(true);
    expect(isLibraryOnlyProfile(gatewayProfile)).toBe(true);
    expect(isLibraryOnlyProfile(stored.profiles[1])).toBe(false);

    // Legacy groups no longer hold Planner (moved off Claude) and never hold `any`.
    const legacyGroups = structuredClone(perProviderPreferences);
    legacyGroups.providers.claude.workflows = legacyGroups.providers.claude.workflows.filter(
      (workflow) => workflow.id !== "planner",
    );
    legacyGroups.providers.claude.defaultWorkflowId = "fast-worker";

    const { library } = reconcileProfileLibrary(stored, {
      agentProfiles: localProfiles,
      sharedProviderPreferences: legacyGroups,
      providers: accounts,
    });

    const moved = library.profiles.find((p) => p.id === "shared-profile/claude/planner");
    expect(moved && profileModels(moved)).toEqual([
      { provider: "codex", model: "gpt-6.2-sol", modeId: "auto" },
    ]);
    const universal = library.profiles.find((p) => p.id === gatewayProfile.id);
    expect(universal && profileModels(universal)).toEqual([
      { provider: "litellm-account-openrouter", model: "deepseek-r1" },
    ]);
    // Legacy group default must not clobber a library-only defaultProfileId.
    expect(library.defaultProfileId).toBe(gatewayProfile.id);
    expect(library.profiles.filter((p) => p.isDefault).map((p) => p.id)).toEqual([
      gatewayProfile.id,
    ]);
  });
});
