import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { ProviderPreferences } from "@getpaseo/protocol/messages";
import { InstallationConfigSchema } from "../config.js";
import { createInstallationProfiles, prepareRecoveryDirectory } from "./runtime.js";
import type { ProfileSharingState } from "./service.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).toReversed()) await dispose();
});

const installationId = "00000000-0000-4000-8000-000000000001";
const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

function groups(): Record<string, ProviderPreferences> {
  return {
    claude: {
      defaults: {},
      preferredModels: [],
      preferredThinkingOptions: [],
      defaultWorkflowId: "planner",
      workflows: [
        {
          id: "planner",
          name: "Planner",
          provider: "claude",
          model: "claude-opus-5-5",
        },
        {
          id: "fast-worker",
          name: "Fast worker",
          provider: "claude",
          model: "claude-sonnet-5-5",
        },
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

/** A coordinator state folder with the shared-profile groups an earlier build wrote. */
async function coordinator() {
  const stateDir = await mkdtemp(join(tmpdir(), "profile-list-unreadable-"));
  cleanup.push(() => rm(stateDir, { recursive: true, force: true }));
  const directory = join(stateDir, "shared-profiles");
  await mkdir(directory, { recursive: true });
  const state: ProfileSharingState = {
    version: 1,
    revision: 1,
    providers: groups(),
    provisionedProviders: [],
    sources: {
      host: {
        projection: {
          version: 1,
          revision: 1,
          installation: {
            installationId,
            environment: "host",
            serverId: "host",
            revision: 1,
          },
          providers: groups(),
          legacyProfiles: {},
        },
        base: groups(),
        workflowIds: {},
        error: null,
        conflicts: [],
        conflictValues: [],
        conflictRevision: null,
        retainedWorkflows: {},
      },
    },
  };
  writeFileSync(join(directory, "state.json"), JSON.stringify(state, null, 2), {
    mode: 0o600,
  });
  const config = InstallationConfigSchema.parse({
    public: {
      version: 1,
      installationId,
      origin: "https://example.test",
      environments: [
        {
          kind: "host",
          serverId: "host",
          endpoint: "127.0.0.1:9",
          useTls: false,
        },
      ],
    },
    listenPort: 4000,
    webDistDir: stateDir,
    stateDir,
    ownerPasswordHash: "$2-fixture",
    hostAgentTokenHash: "a".repeat(64),
    containerAgentTokenHash: "b".repeat(64),
    host: {
      endpoint: "127.0.0.1:9",
      password: "fixture",
      launchdService: "gui/501/local.vorteo.demo",
    },
  });
  return {
    directory,
    libraryFile: join(directory, "library.json"),
    start: () => createInstallationProfiles(config),
  };
}

test.each([
  [
    "a later version",
    (valid: string) => JSON.stringify({ ...JSON.parse(valid), version: 3, ranking: [] }),
  ],
  ["a truncated file", (valid: string) => valid.slice(0, Math.floor(valid.length / 2))],
])(
  "N9: %s: the coordinator starts, keeps the file untouched, and adopts edits made meanwhile once it is restored",
  async (_case, damage) => {
    const { directory, libraryFile, start } = await coordinator();
    // The first start creates the list and records what migration could not carry over.
    const first = start();
    expect(first.ownerProfileLibrary()?.defaultProfileId).toBe("shared-profile/claude/planner");
    // S7, checked softly so the N9 part below still runs when it fails.
    const records = join(directory, "migration-issues");
    const issueRecords = () => (existsSync(records) ? readdirSync(records) : []);
    expect.soft(issueRecords()).toHaveLength(1);
    const record = issueRecords()[0]
      ? JSON.parse(readFileSync(join(records, issueRecords()[0]), "utf8"))
      : { issues: [] };
    expect.soft(record.issues).toContainEqual({
      profileId: "shared-profile/claude/planner",
      reason: "default-chosen-by-order",
    });
    const valid = readFileSync(libraryFile, "utf8");

    writeFileSync(libraryFile, damage(valid), { mode: 0o600 });
    const damaged = sha(libraryFile);
    const latched = start();
    expect(latched.ownerProfileLibrary()).toBeNull();
    expect(latched.profileLibrary("host")).toBeUndefined();
    const [notice, ...more] = latched.takeNotices();
    expect(more).toEqual([]);
    expect(notice).toContain(libraryFile);
    // The owner edits per-provider profiles meanwhile, including the Claude default.
    const providers = structuredClone(latched.inspect()!.providers);
    providers.claude.workflows[0].name = "Planner 2";
    providers.claude.defaultWorkflowId = "fast-worker";
    await latched.patch({
      expectedRevision: latched.inspect()!.revision,
      providers,
    });
    await expect(
      latched.patchLibrary({
        expectedRevision: latched.inspect()!.revision,
        library: JSON.parse(valid),
      }),
    ).rejects.toMatchObject({ code: "profile_list_unavailable" });
    expect(sha(libraryFile)).toBe(damaged);
    // A restart with the file still unreadable changes nothing either.
    expect(start().ownerProfileLibrary()).toBeNull();
    expect(sha(libraryFile)).toBe(damaged);

    // Recovery: the owner restores the file and restarts.
    writeFileSync(libraryFile, valid, { mode: 0o600 });
    const restored = start();
    expect(restored.takeNotices()).toEqual([]);
    const library = restored.ownerProfileLibrary();
    expect(library?.profiles[0].name).toBe("Planner 2");
    expect(library?.defaultProfileId).toBe("shared-profile/claude/fast-worker");
    expect(existsSync(libraryFile)).toBe(true);
    expect.soft(issueRecords()).toHaveLength(1);
  },
);

test("private receipt rotation reserves a slot without displacing the active recovery", async () => {
  const { directory } = await coordinator();
  const folder = join(directory, "deletions");
  await mkdir(folder);
  chmodSync(folder, 0o755);
  const ids = Array.from({ length: 51 }, () => randomUUID());
  for (const [index, id] of ids.entries()) {
    const file = join(folder, id + ".json");
    writeFileSync(file, id);
    utimesSync(file, index + 1, index + 1);
  }
  writeFileSync(join(folder, "other.json"), "unrelated");
  await prepareRecoveryDirectory(folder, ids[0]);
  const retained = [ids[0], ...ids.slice(3)].map((id) => id + ".json");
  expect(readdirSync(folder).sort()).toEqual([...retained, "other.json"].sort());
  expect(readFileSync(join(folder, ids[0] + ".json"), "utf8")).toBe(ids[0]);
  if (process.platform !== "win32") expect(statSync(folder).mode & 0o777).toBe(0o700);
});
