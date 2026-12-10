import { describe, expect, test } from "vitest";
import {
  profileModels,
  withProfileModels,
  type ProfileLibrary,
} from "@getpaseo/protocol/agent-profile";
import type { ProviderPreferences, SharedProviderPreferences } from "@getpaseo/protocol/messages";
import { resolveProfileLaunch } from "../../agent/create-agent/profile.js";
import { PersistedConfigSchema } from "../../persisted-config.js";
import { ProfileLibraryInvalid } from "./library.js";
import { ProfileSharingConflict } from "./merge.js";
import { readInstallationProfileConfig, type InstallationProfileReader } from "./admission.js";
import {
  InstallationProfiles,
  type ProfileSharingJournal,
  type ProfileSharingState,
} from "./service.js";

const installation = {
  installationId: "00000000-0000-4000-8000-000000000001",
  environment: "host" as const,
  serverId: "host",
  revision: 1,
};

function providers(): Record<string, ProviderPreferences> {
  return {
    claude: {
      defaults: { modeId: "default" },
      preferredModels: [],
      preferredThinkingOptions: [],
      defaultWorkflowId: "planner",
      workflows: [
        {
          id: "planner",
          name: "Planner",
          provider: "claude",
          model: "claude-opus-5-5",
          thinkingOptionId: "high",
          instructions: "Plan before you build.",
        },
        { id: "fast-worker", name: "Fast worker", provider: "claude", model: "claude-sonnet-5-5" },
      ],
    },
    codex: {
      defaults: {},
      preferredModels: [],
      preferredThinkingOptions: [],
      defaultWorkflowId: "coder",
      workflows: [{ id: "coder", name: "Coder", provider: "codex", model: "gpt-6.2-sol" }],
    },
  };
}

function projection(groups: Record<string, ProviderPreferences>): SharedProviderPreferences {
  return {
    version: 1,
    revision: 1,
    installation,
    providers: groups,
    legacyProfiles: {
      "planner-on-work-account": {
        provider: "claude",
        providerType: "claude",
        workflowId: "planner",
      },
    },
  };
}

/** Two files, as on disk: the shared-profile state and the separate version 2 list. */
class Journal implements ProfileSharingJournal {
  state: ProfileSharingState;
  library: ProfileLibrary | null = null;
  libraryWrites = 0;
  constructor() {
    const groups = providers();
    this.state = {
      version: 1,
      revision: 1,
      providers: groups,
      provisionedProviders: [],
      sources: {
        host: {
          projection: projection(groups),
          base: groups,
          workflowIds: {},
          error: null,
          conflicts: [],
          conflictValues: [],
          conflictRevision: null,
          retainedWorkflows: {},
        },
      },
    };
  }
  read() {
    return structuredClone(this.state);
  }
  write(state: ProfileSharingState) {
    this.state = structuredClone(state);
  }
  backup() {}
  readLibrary() {
    return structuredClone(this.library);
  }
  writeLibrary(library: ProfileLibrary) {
    this.libraryWrites++;
    this.library = structuredClone(library);
  }
}

const restart = (journal: Journal) =>
  new InstallationProfiles(journal, [], installation.installationId);

describe("installation profile library", () => {
  test("migrates once, in its own file, with ids kept and a default", () => {
    const journal = new Journal();
    restart(journal);
    expect(journal.library?.profiles.map((profile) => profile.id)).toEqual([
      "shared-profile/claude/planner",
      "shared-profile/claude/fast-worker",
      "shared-profile/codex/coder",
    ]);
    expect(journal.library?.defaultProfileId).toBe("shared-profile/claude/planner");
    restart(journal);
    expect(journal.libraryWrites).toBe(1);
    expect(JSON.stringify(journal.state)).not.toContain("profileVersion");
  });

  test("an older client's save merges back; what it cannot see survives restarts", async () => {
    const journal = new Journal();
    restart(journal);
    // A library-aware editor added a second acceptable model to Planner.
    const library = structuredClone(journal.library as ProfileLibrary);
    library.profiles[0] = withProfileModels(library.profiles[0], [
      ...profileModels(library.profiles[0]),
      { provider: "codex", model: "gpt-6.2-sol", modeId: "auto" },
    ]);
    library.aliases["old-planner-id"] = "shared-profile/claude/planner";
    journal.library = library;

    const service = restart(journal);
    const groups = structuredClone(journal.state.providers);
    groups.claude.workflows[0].name = "Planner 2";
    groups.claude.workflows.splice(1, 1);
    groups.codex.workflows.push({ id: "reviewer", name: "Reviewer", provider: "codex" });
    await service.patch({ expectedRevision: journal.state.revision, providers: groups });

    for (const current of [journal.library, restart(journal).ownerProfileLibrary()]) {
      const planner = current?.profiles[0];
      expect(planner?.name).toBe("Planner 2");
      expect(planner && profileModels(planner).map((entry) => entry.model)).toEqual([
        "claude-opus-5-5",
        "gpt-6.2-sol",
      ]);
      expect(current?.profiles.map((profile) => profile.id)).toEqual([
        "shared-profile/claude/planner",
        "shared-profile/codex/coder",
        "shared-profile/codex/reviewer",
      ]);
      expect(current?.defaultProfileId).toBe("shared-profile/claude/planner");
      expect(current?.aliases["old-planner-id"]).toBe("shared-profile/claude/planner");
    }
    // The per-provider groups that older coordinators and daemons read hold no version 2 keys.
    expect(JSON.stringify(journal.state)).not.toMatch(/profileVersion|"models"/);
  });

  test("a daemon launches an id only the library still knows", () => {
    const journal = new Journal();
    restart(journal);
    (journal.library as ProfileLibrary).aliases["old-planner-id"] = "shared-profile/claude/planner";
    const service = restart(journal);
    const preferences = service.admission("host");
    const config = {
      mcp: { injectIntoAgents: false },
      providers: {},
      sharedProviderPreferences: preferences,
    };
    const launch = { provider: "claude", profileId: "old-planner-id", cwd: "/work" };
    expect(() => resolveProfileLaunch(launch, [], 0, config as never, "host")).toThrow(
      "Selected profile not found.",
    );
    const admitted = { ...config, profileLibrary: service.profileLibrary("host") };
    const resolved = resolveProfileLaunch(launch, [], 0, admitted as never, "host");
    expect(resolved.profileLaunch?.profile.id).toBe("shared-profile/claude/planner");
    expect(resolved.model).toBe("claude-opus-5-5");
    // The environment's own earlier ids resolve as before.
    const legacy = resolveProfileLaunch(
      { ...launch, profileId: "planner-on-work-account" },
      [],
      0,
      admitted as never,
      "host",
    );
    expect(legacy.model).toBe("claude-opus-5-5");
  });

  test("the daemon keeps the list in memory; its config file stays loadable by older daemons", async () => {
    const journal = new Journal();
    const service = restart(journal);
    const local = {
      mcp: { injectIntoAgents: false },
      sharedProviderPreferences: service.admission("host"),
    };
    const before = structuredClone(local);
    const reader: InstallationProfileReader = {
      read: async () => ({
        ...service.admission("host"),
        profileLibrary: service.profileLibrary("host"),
      }),
    };
    const admitted = await readInstallationProfileConfig(local as never, reader);
    expect(admitted.profileLibrary?.defaultProfileId).toBe("shared-profile/claude/planner");
    expect(admitted.sharedProviderPreferences).not.toHaveProperty("profileLibrary");
    expect(local).toEqual(before);
    // The daemon section of config.json is strict, so an older daemon refuses unknown keys.
    // This parser is unchanged by this change: it is the one an older daemon runs.
    const written = { daemon: { sharedProviderPreferences: local.sharedProviderPreferences } };
    expect(PersistedConfigSchema.safeParse(written).success).toBe(true);
    expect(
      PersistedConfigSchema.safeParse({
        daemon: { ...written.daemon, profileLibrary: admitted.profileLibrary },
      }).success,
    ).toBe(false);
  });
});

describe("saving the list from a client that reads it", () => {
  const plannerWithSol = (library: ProfileLibrary, first: "claude" | "codex" = "claude") => {
    const next = structuredClone(library);
    const claude = {
      provider: "claude",
      model: "claude-opus-5-5",
      thinkingOptionId: "high",
      modeId: "default",
    };
    const codex = {
      provider: "codex",
      model: "gpt-6.2-sol",
      modeId: "auto",
      featureValues: { serviceTier: "fast" },
    };
    next.profiles[0] = withProfileModels(
      next.profiles[0],
      first === "claude" ? [claude, codex] : [codex, claude],
    );
    return next;
  };

  test("an unchanged save changes nothing", async () => {
    const journal = new Journal();
    const service = restart(journal);
    const before = structuredClone(journal.state);
    const library = service.ownerProfileLibrary() as ProfileLibrary;
    await service.patchLibrary({ expectedRevision: before.revision, library });
    expect(journal.state).toEqual(before);
  });

  test("writes the list and keeps the per-provider groups in step in one revision", async () => {
    const journal = new Journal();
    const service = restart(journal);
    const revision = journal.state.revision;
    const library = plannerWithSol(service.ownerProfileLibrary() as ProfileLibrary);
    library.defaultProfileId = "shared-profile/codex/coder";
    library.profiles.push(
      withProfileModels({ id: "shared-profile/codex/scribe", name: "Scribe", provider: "codex" }, [
        { provider: "codex", model: "gpt-6.2-sol" },
      ]),
    );
    const saved = await service.patchLibrary({ expectedRevision: revision, library });
    expect(saved.revision).toBe(revision + 1);
    expect(journal.state.providers.claude.workflows[0]).toEqual(providers().claude.workflows[0]);
    expect(journal.state.providers.codex.defaultWorkflowId).toBe("coder");
    expect(journal.state.providers.codex.workflows.map((workflow) => workflow.id)).toEqual([
      "coder",
      "scribe",
    ]);
    expect(JSON.stringify(journal.state)).not.toMatch(/profileVersion|"models"|legacyIds/);
    const reloaded = restart(journal).ownerProfileLibrary();
    expect(reloaded && profileModels(reloaded.profiles[0]).map((entry) => entry.model)).toEqual([
      "claude-opus-5-5",
      "gpt-6.2-sol",
    ]);
    expect(reloaded?.defaultProfileId).toBe("shared-profile/codex/coder");
  });

  test("an older app saving in between makes the save conflict; a re-read save keeps both", async () => {
    const journal = new Journal();
    const service = restart(journal);
    const read = {
      revision: journal.state.revision,
      library: service.ownerProfileLibrary() as ProfileLibrary,
    };
    const groups = structuredClone(journal.state.providers);
    groups.claude.workflows[0].name = "Planner renamed by an older app";
    await service.patch({ expectedRevision: read.revision, providers: groups });
    await expect(
      service.patchLibrary({
        expectedRevision: read.revision,
        library: plannerWithSol(read.library),
      }),
    ).rejects.toBeInstanceOf(ProfileSharingConflict);

    const reread = service.ownerProfileLibrary() as ProfileLibrary;
    expect(reread.profiles[0].name).toBe("Planner renamed by an older app");
    await service.patchLibrary({
      expectedRevision: journal.state.revision,
      library: plannerWithSol(reread),
    });
    const final = restart(journal).ownerProfileLibrary();
    expect(final?.profiles[0].name).toBe("Planner renamed by an older app");
    expect(final && profileModels(final.profiles[0])).toHaveLength(2);
    expect(journal.state.providers.claude.workflows[0].name).toBe(
      "Planner renamed by an older app",
    );
  });

  test("older readers see the model from the profile's own provider, wherever it sits", async () => {
    const journal = new Journal();
    const service = restart(journal);
    const library = plannerWithSol(service.ownerProfileLibrary() as ProfileLibrary, "codex");
    await service.patchLibrary({ expectedRevision: journal.state.revision, library });
    expect(journal.state.providers.claude.workflows[0].model).toBe("claude-opus-5-5");
    const reloaded = restart(journal).ownerProfileLibrary();
    expect(reloaded && profileModels(reloaded.profiles[0]).map((entry) => entry.provider)).toEqual([
      "codex",
      "claude",
    ]);
  });

  test("refuses a profile older readers could not launch", async () => {
    const journal = new Journal();
    const service = restart(journal);
    const library = structuredClone(service.ownerProfileLibrary() as ProfileLibrary);
    library.profiles[0] = withProfileModels(library.profiles[0], [
      { provider: "codex", model: "gpt-6.2-sol" },
    ]);
    const before = structuredClone(journal.state);
    await expect(
      service.patchLibrary({ expectedRevision: before.revision, library }),
    ).rejects.toBeInstanceOf(ProfileLibraryInvalid);
    expect(journal.state).toEqual(before);
  });
});
