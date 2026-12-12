import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StoredAgentRecord } from "../../../agent/agent-storage.js";
import { createPersistedWorkspaceRecord } from "../../../workspace-registry.js";
import { recoverPausedLean } from "../pause.js";
import { createLeanStateStore } from "../state.js";
import { finishPausedMachineBuilder } from "../runtime.js";
import type { LeanLedger, RunnerRef } from "../types.js";
import { createGitClaimStore } from "./claim-git.js";
import {
  createMachineLeasePort,
  createUnsignedHostLeasePort,
  type AtomicWorkRef,
  type UnsignedHostClaimOptions,
} from "./claims.js";
import { signMachinePayload, verifyMachinePayload } from "./host-key.js";
import { createPausedMachineCleanup } from "./paused-cleanup.js";
import { retryPausedHostClaims } from "./paused-retry.js";
import { resolveMachineRoles } from "./roles.js";
import * as provisioning from "../builder-provisioning.js";
import { createBuilderExecutableResolver } from "../runner-provenance.js";
import type { LaunchLedger } from "../runners.js";
import { verifiedHostBuilderPool } from "./host-worktree-custody.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "paused-claim-release-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const here = "fixture/local";
const repository = "owner/offline";
const head = "a".repeat(40);
const moved = "b".repeat(40);
const issue = 12;
const now = () => new Date("2026-11-27T23:00:00Z");
function git(args: string[]): string {
  return execFileSync("/usr/bin/git", args, {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: "/usr/bin:/bin",
      HOME: root,
      GIT_ALLOW_PROTOCOL: "file",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@invalid",
    },
  }).trim();
}

async function fixture(savedHead = head, unsigned = false) {
  const localRemote = join(root, "fixture.git");
  const cwd = join(root, "claims.git");
  // Only two private fixture repositories; no workspace or network I/O.
  git(["init", "--bare", "--quiet", localRemote]);
  git(["init", "--bare", "--quiet", cwd]);
  git(["--git-dir", cwd, "remote", "add", "origin", localRemote]);
  const keys = unsigned ? null : generateKeyPairSync("ed25519");
  const pem = keys?.publicKey.export({ type: "spki", format: "pem" }).toString();
  const config = {
    version: 1,
    mode: "lean",
    order: [here],
    ...(pem ? { machines: { [here]: { publicKey: pem } } } : {}),
  };
  const roles = resolveMachineRoles(config, here).roles!;
  const replacement =
    keys &&
    generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
  const replacementRoles =
    replacement &&
    resolveMachineRoles(
      {
        ...config,
        machines: { [here]: { publicKey: replacement } },
      },
      here,
    ).roles!;
  const controls = {
    paused: true,
    independent: true,
    enrolled: true,
    rotated: false,
    charge: 0,
    beforePush: () => {},
    read: 0,
    moveOnRead: Infinity,
  };
  const readWorkHead = async () => (++controls.read >= controls.moveOnRead ? moved : savedHead);
  const sign = async (payload: Uint8Array) => {
    if (!keys) throw new Error("Host dispatch must not sign.");
    return signMachinePayload(keys.privateKey, payload);
  };
  const store = createGitClaimStore({
    cwd,
    repository,
    localRemote,
    chargeMutation: async () => {},
  });
  const core: UnsignedHostClaimOptions = {
    repository,
    installation: here,
    refs: store,
    now,
    readWorkHead,
    prepare: async () => ({ brief: "fixture", checkedHeadSha: null }),
    ensureWorkBranch: async () => {},
    pushSavedWork: async () => {
      throw new Error("No workspace writes.");
    },
    isPrimary: () => true,
  };
  const port = (options: UnsignedHostClaimOptions) =>
    unsigned
      ? createUnsignedHostLeasePort(options)
      : createMachineLeasePort({
          ...options,
          sign,
          verify: (holder, payload, signature) =>
            Boolean(pem && holder === here && verifyMachinePayload(pem, payload, signature)),
        });
  const claims = port(core);
  // A missing claim must start without an existing work head.
  const install = port({
    ...core,
    readWorkHead: async () => (published ? savedHead : null),
    ...(unsigned
      ? {
          prepare: async () => ({ brief: "fixture", checkedHeadSha: null, workBase: savedHead }),
          verifyWorkBase: async () => true,
          refs: {
            ...store,
            async compareAndSwapWork(
              number: number,
              revision: string | null,
              body: string,
              update: AtomicWorkRef,
            ) {
              await update.authorize();
              const saved = await store.compareAndSwap(number, revision, body);
              if (saved) published = true;
              return saved;
            },
          },
        }
      : {}),
    ensureWorkBranch: async () => {
      published = true;
    },
  });
  let published = false;
  const acquired = await install.acquire(issue);
  if (acquired.outcome !== "claimed") throw new Error("Fixture claim unavailable");
  const snapshot = (await claims.readClaim(issue))!;
  const state = createLeanStateStore(root);
  await state.mutate("local", (ledger) => {
    ledger.leases[issue] = acquired.lease;
  });
  controls.read = 0;
  const cleanup = createPausedMachineCleanup({
    projectId: "local",
    issue,
    installation: here,
    primary: here,
    state,
    git: { cwd, repository, localRemote },
    now,
    readWorkHead,
    isOwnerPaused: async () => controls.paused,
    canVerifySavedWork: async () => controls.independent,
    ...(unsigned
      ? {
          mode: "unsigned-host" as const,
          refreshPinnedRoles: async () => ({ here, primary: here }),
        }
      : {
          sign,
          async refreshPinnedRoles() {
            if (!controls.enrolled) return null;
            return controls.rotated ? replacementRoles || null : roles;
          },
        }),
    chargeMutation: async () => {
      controls.charge++;
      controls.beforePush();
    },
  });
  const input = {
    issue,
    claimRevision: snapshot.revision,
    claimGeneration: snapshot.record.generation,
    savedHead,
  };
  const outcome = async () =>
    (
      (await state.read("local")) as LeanLedger & {
        pausedMachineCleanups?: Record<number, { result: unknown }>;
      }
    ).pausedMachineCleanups?.[issue]?.result;
  return { claims, cleanup, controls, input, state, outcome, cwd, localRemote, store };
}

it("rejects release and recording for a different issue without charging", async () => {
  const { cleanup, controls, input, outcome } = await fixture();
  await expect(cleanup.release({ ...input, issue: issue + 1 })).rejects.toThrow(
    "different Factory issue",
  );
  await expect(
    cleanup.record({
      issue: issue + 1,
      claimGeneration: null,
      result: { kind: "blocked", reason: "fixture" },
    }),
  ).rejects.toThrow("different Factory issue");
  expect(controls.charge).toBe(0);
  expect(await outcome()).toBeUndefined();
});

it.each(["saved", "dirty", "unproven"] as const)(
  "checks the paused lifecycle for %s native Host work",
  async (kind) => {
    const worktree = join(root, "native-fixture");
    git(["init", "--quiet", worktree]);
    const readme = join(worktree, "README.md");
    await writeFile(readme, "saved\n");
    git(["-C", worktree, "add", "README.md"]);
    git(["-C", worktree, "commit", "--quiet", "-m", "Saved fixture"]);
    const savedHead = git(["-C", worktree, "rev-parse", "HEAD^{commit}"]);
    const { cleanup, controls, claims, outcome, state } = await fixture(savedHead, true);
    if (kind === "dirty") await writeFile(readme, "unsaved\n");
    controls.independent = kind !== "unproven";
    const runner: RunnerRef = {
      agentId: "builder",
      role: "lead",
      serverId: null,
      account: "local",
      accountDefinition: "fixture",
      providerType: "codex",
      openedAt: now().toISOString(),
      attempt: 1,
    };
    await state.mutate("local", (ledger) => {
      ledger.runners[runner.agentId] = { ...runner, issue, closedAt: null, closeReason: null };
    });
    const inspections: Array<true | undefined> = [];
    let quiesced = false;
    let archivedAgent = false;
    await finishPausedMachineBuilder({
      issue,
      here,
      now,
      cleanup,
      readClaim: () => claims.readClaim(issue),
      localBuilder: async () => runner,
      async quiesce() {
        quiesced = true;
      },
      async savedHead(_runner, _generation, archived) {
        expect(quiesced).toBe(true);
        expect(Boolean(archived)).toBe(archivedAgent);
        inspections.push(archived);
        if (git(["-C", worktree, "status", "--porcelain=v1"])) throw new Error("Fixture is dirty.");
        return git(["-C", worktree, "rev-parse", "HEAD^{commit}"]);
      },
      async archive() {
        archivedAgent = true;
      },
    });
    const genericRunnerLookup = vi.fn(() => null);
    const genericRelease = vi.fn(async () => true);
    const fallback = recoverPausedLean({
      projectId: "local",
      serverId: "fixture",
      readProject: async () => ({
        enabled: true,
        paused: true,
        cleanupPending: true,
        mode: "lean",
        repository,
        roles: {},
        workers: {
          planning: true,
          plannerProfileId: null,
          workerProfileId: null,
          reviewerProfileId: null,
        },
      }),
      state,
      now,
      workspaces: { get: async () => null },
      runner: {
        agentStorage: { get: async () => null },
        agentManager: {
          getAgent: genericRunnerLookup,
          hasInFlightRun: () => false,
          cancelAgentRun: vi.fn(),
          closeAgent: vi.fn(),
        },
      },
      github: { rest: vi.fn() },
      claimMode: async () => "machine",
      canReleaseLeases: genericRelease,
    });
    if (kind === "saved") await expect(fallback).resolves.toBeUndefined();
    else await expect(fallback).rejects.toThrow("machine claims or runners still in custody");
    expect(genericRunnerLookup).not.toHaveBeenCalled();
    expect(genericRelease).not.toHaveBeenCalled();
    expect(inspections).toEqual(
      { saved: [undefined, true], dirty: [undefined], unproven: [] }[kind],
    );
    expect(archivedAgent).toBe(kind === "saved");
    expect((await claims.readClaim(issue))?.record.released).toBe(kind === "saved");
    const ledger = await state.read("local");
    expect(ledger.runners[runner.agentId].closedAt).toBe(
      kind === "saved" ? now().toISOString() : null,
    );
    expect(ledger.leases[issue].released).toBe(kind === "saved");
    expect(await outcome()).toMatchObject({ kind: kind === "saved" ? "released" : "blocked" });
  },
);

it("releases the exact independently saved claim once and records the signed result", async () => {
  const { claims, cleanup, controls, input, state, outcome } = await fixture();
  await expect(
    cleanup.record({
      issue,
      claimGeneration: input.claimGeneration,
      result: { kind: "released", savedHead: head },
    }),
  ).rejects.toThrow("no verified");
  await cleanup.release(input);
  const released = (await claims.readClaim(issue))!;
  expect(released.revision).not.toEqual(input.claimRevision);
  expect(released.record).toMatchObject({
    generation: input.claimGeneration,
    released: true,
    submission: null,
  });
  await cleanup.record({
    issue,
    claimGeneration: input.claimGeneration,
    result: { kind: "released", savedHead: head },
  });
  expect(await outcome()).toEqual({ kind: "released", savedHead: head });
  expect((await state.read("local")).leases[issue].released).toBe(true);
  await expect(cleanup.release(input)).rejects.toThrow("changed or expired");
  expect(controls.charge).toBe(1);
});

it("records unsupported workspace custody without charging or touching the live claim", async () => {
  const { cleanup, controls, outcome, claims } = await fixture();
  controls.independent = false;
  await expect(cleanup.assertPaused()).rejects.toThrow("No trusted saved-work check");
  await cleanup.record({
    issue,
    claimGeneration: null,
    result: { kind: "blocked", reason: "generic fallback" },
  });
  expect(await outcome()).toMatchObject({
    kind: "blocked",
    reason: expect.stringContaining("worktree and claim were kept"),
  });
  expect((await claims.readClaim(issue))?.record.released).toBe(false);
  expect(controls.charge).toBe(0);
});

it("refuses a changed generation and rechecks owner pause after charging before any push", async () => {
  const { cleanup, controls, input, claims } = await fixture();
  await expect(
    cleanup.release({ ...input, claimGeneration: "d65a7efb-d3a8-476d-9fdf-367993d7c87f" }),
  ).rejects.toThrow("changed or expired");
  expect(controls.charge).toBe(0);
  controls.beforePush = () => {
    controls.paused = false;
  };
  await expect(cleanup.release(input)).rejects.toThrow("no longer paused");
  expect((await claims.readClaim(issue))?.record.released).toBe(false);
});

it("records an uncertain release if the remote head moves after the signed CAS", async () => {
  const { cleanup, controls, input, claims, state, outcome } = await fixture();
  controls.moveOnRead = 3;
  await expect(cleanup.release(input)).rejects.toThrow("may have landed");
  expect((await claims.readClaim(issue))?.record.released).toBe(true);
  await cleanup.record({
    issue,
    claimGeneration: input.claimGeneration,
    result: { kind: "blocked", reason: "generic fallback" },
  });
  expect(await outcome()).toMatchObject({
    kind: "blocked",
    reason: expect.stringContaining("may have landed"),
  });
  expect((await state.read("local")).leases[issue].released).toBe(false);
});

it("verifies the candidate against the owner keys again after charging", async () => {
  const { cleanup, controls, input, claims } = await fixture();
  controls.beforePush = () => {
    controls.rotated = true;
  };
  await expect(cleanup.release(input)).rejects.toThrow("signing key is no longer enrolled");
  expect((await claims.readClaim(issue))?.revision).toBe(input.claimRevision);
  expect(controls.charge).toBe(1);
});

async function linkedHostWorktree() {
  const projectId = "local";
  const key = `builder-${issue}`;
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const pool = join(root, "factory", "lean", "runner-workspaces", hash(projectId));
  await mkdir(pool, { recursive: true, mode: 0o700 });
  const mainRepoRoot = join(pool, "repository.git");
  const cwd = join(pool, key);
  const seed = join(root, "seed");
  git(["init", "--quiet", seed]);
  git(["-C", seed, "commit", "--allow-empty", "--quiet", "-m", "Fixture"]);
  git(["init", "--bare", "--quiet", mainRepoRoot]);
  git([
    "--git-dir",
    mainRepoRoot,
    "remote",
    "add",
    "origin",
    `https://github.com/${repository}.git`,
  ]);
  const branch = `factory/issue-${issue}`;
  git(["--git-dir", mainRepoRoot, "fetch", "--quiet", seed, `HEAD:refs/heads/${branch}`]);
  git(["--git-dir", mainRepoRoot, "worktree", "add", "--quiet", cwd, branch]);
  const workspaceId = `wks_${hash(`${projectId}/${key}`).slice(0, 16)}`;
  const input: Parameters<typeof verifiedHostBuilderPool>[0] = {
    host: { paseoHome: root, topology: "host-only", guestRoots: [] },
    projectId,
    installation: here,
    issue,
    runner: {
      agentId: "assigned",
      installation: here,
      issue,
      role: "lead",
      serverId: null,
      account: "account",
    },
    session: { agentId: "assigned", workspaceId, provider: "account" },
    workspace: {
      workspaceId,
      projectId,
      kind: "worktree",
      branch,
      cwd,
      worktreeRoot: cwd,
      mainRepoRoot,
      archivedAt: null,
    },
  };
  return { input, seed };
}

it("selects the project executable only for the sealed local Builder and managed account", async () => {
  const { input } = await linkedHostWorktree();
  const { projectId, workspace, runner } = input;
  const record = createPersistedWorkspaceRecord({
    ...workspace,
    kind: "worktree",
    displayName: "fixture",
    createdAt: now().toISOString(),
    updatedAt: now().toISOString(),
  });
  await writeFile(
    join(root, "factory", "projects.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: {
        [projectId]: {
          repository,
          enabled: true,
          paused: false,
          mode: "lean",
          home: { environment: "host", projectId },
          workers: { workerProfileId: null, reviewerProfileId: null },
          roles: {},
        },
      },
    }),
  );
  await createLeanStateStore(root).mutate(projectId, (data: LaunchLedger) => {
    data.pendingRunnerLaunches = {
      [runner.agentId]: {
        issue,
        workspaceId: workspace.workspaceId,
        runner: {
          ...runner,
          role: "lead",
          providerType: "codex",
          accountDefinition: "definition",
          openedAt: now().toISOString(),
          attempt: 1,
        },
        choice: {
          providerType: "codex",
          account: "account",
          accountDefinition: "definition",
          profileId: null,
          expectedQuotaModel: null,
        },
      },
    };
  });
  const select = createBuilderExecutableResolver(root, "fixture", {
    get: async (id) => (id === record.workspaceId ? record : null),
    list: async () => [record],
  });
  const provision = vi
    .spyOn(provisioning, "readManagedBuilderExecutable")
    .mockResolvedValue("/opt/factory/bin/codex");
  try {
    const session = { agentId: runner.agentId, cwd: record.cwd };
    expect(await select(session, "account", "definition")).toBe("/opt/factory/bin/codex");
    expect(provision).toHaveBeenCalledWith(root, "fixture", projectId, repository);
    await expect(select(session, "other", "definition")).rejects.toThrow(
      /assigned managed account/,
    );
    await expect(
      select({ ...session, agentId: "unassigned" }, "account", "definition"),
    ).rejects.toThrow(/assigned managed account/);
    expect(await select({ ...session, cwd: root }, "account", "definition")).toBeNull();
    provision.mockResolvedValue(null);
    expect(await select(session, "account", "definition")).toBeNull();
  } finally {
    provision.mockRestore();
  }
});

it("accepts the exact assigned Host linked worktree and fences overlapping or missing inventory", async () => {
  const { input, seed } = await linkedHostWorktree();
  expect(await verifiedHostBuilderPool(input)).toEqual({
    cwd: input.workspace.cwd,
    repo: input.workspace.mainRepoRoot,
  });
  const guestRoots = join(input.workspace.cwd, "shared");
  await mkdir(guestRoots);
  expect(
    await verifiedHostBuilderPool({
      ...input,
      host: { ...input.host, topology: "paired", guestRoots: [guestRoots] },
    }),
  ).toBeNull();
  expect(
    await verifiedHostBuilderPool({
      ...input,
      host: { ...input.host, topology: "paired", guestRoots: null },
    }),
  ).toBeNull();
  expect(
    await verifiedHostBuilderPool({
      ...input,
      host: { ...input.host, topology: "paired", guestRoots: [seed] },
    }),
  ).toEqual({ cwd: input.workspace.cwd, repo: input.workspace.mainRepoRoot });
  expect(
    await verifiedHostBuilderPool({
      ...input,
      session: { ...input.session, agentId: "unassigned" },
    }),
  ).toBeNull();
});

it.each(["dirty", "origin", "takeover", "unproven stop", "lost ledger write"] as const)(
  "reconciles paused Host work after restart with %s",
  async (condition) => {
    const { input: custody } = await linkedHostWorktree();
    const { projectId, workspace, runner, host } = custody;
    const workspaceRecord = createPersistedWorkspaceRecord({
      ...workspace,
      mainRepoRoot: workspace.cwd,
      kind: "worktree",
      displayName: "Builder",
      createdAt: now().toISOString(),
      updatedAt: now().toISOString(),
    });
    const savedHead = git(["-C", workspace.cwd, "rev-parse", "HEAD"]);
    const { claims, input, state, cwd, localRemote, store } = await fixture(savedHead, true);
    git([
      "--git-dir",
      localRemote,
      "fetch",
      "--quiet",
      workspace.cwd,
      `HEAD:refs/heads/${workspace.branch}`,
    ]);
    const leaseBefore = (await state.read(projectId)).leases[issue];
    await state.mutate(projectId, (ledger) => {
      ledger.runners[runner.agentId] = {
        ...runner,
        role: "lead",
        issue,
        openedAt: now().toISOString(),
        attempt: 1,
        accountDefinition: "test",
        providerType: "codex",
        closedAt: null,
        closeReason: null,
      };
      ledger.hostBuilderAssignments = {
        [runner.agentId]: {
          issue,
          account: custody.session.provider,
          workspaceId: workspace.workspaceId,
          branch: `factory/issue-${issue}`,
          generation: input.claimGeneration,
          headSha: savedHead,
        },
      };
    });
    const stored: StoredAgentRecord = {
      id: runner.agentId,
      provider: custody.session.provider,
      cwd: workspace.cwd,
      workspaceId: workspace.workspaceId,
      factoryRunnerProjectId: projectId,
      createdAt: now().toISOString(),
      updatedAt: now().toISOString(),
      labels: {},
      lastStatus: "closed",
    };
    const readProject = async () => ({
      repository,
      mode: "lean" as const,
      enabled: true,
      paused: true,
      cleanupPending: true,
      roles: {},
      workers: {
        planning: true,
        plannerProfileId: null,
        workerProfileId: null,
        reviewerProfileId: null,
      },
    });
    let loaded = condition === "dirty";
    const agentManager = {
      getAgent: () =>
        loaded
          ? {
              provider: stored.provider,
              workspaceId: stored.workspaceId,
              session: { isDurablyHosted: () => true },
            }
          : null,
      hasInFlightRun: () => false,
      cancelAgentRun: vi.fn(async () => ({ status: "settled" as const })),
      closeAgent: vi.fn(async () => {
        loaded = false;
        stored.lastStatus = "closed";
      }),
      archiveSnapshot: vi.fn(async (_id: string, archivedAt: string) => {
        stored.archivedAt = archivedAt;
        return stored;
      }),
    };
    const agentStorage = { get: async () => stored };
    const workspaces = { get: async () => workspaceRecord };
    let activeStore = state;
    const chargeMutation = vi.fn(async () => {
      if (condition === "lost ledger write")
        vi.spyOn(activeStore, "mutate").mockRejectedValueOnce(new Error("Lost ledger write"));
    });
    const resumeCleanup = () =>
      recoverPausedLean({
        projectId,
        serverId: "fixture",
        readProject,
        state: activeStore,
        now,
        workspaces,
        runner: { agentManager, agentStorage },
        github: { rest: vi.fn() },
        claimMode: async () => "machine",
        canReleaseLeases: vi.fn(),
        retryMachineClaims: () =>
          retryPausedHostClaims({
            projectId,
            pauseId: "pause-test",
            installation: here,
            host,
            state: activeStore,
            now,
            assertPaused: async () => {
              expect((await readProject()).paused).toBe(true);
            },
            git: { cwd, localRemote, repository, chargeMutation },
            readWorkHead: async () =>
              git(["--git-dir", localRemote, "rev-parse", `refs/heads/${workspace.branch}`]),
            agentManager,
            agentStorage,
            workspaces,
          }),
      });
    const initialClaim = await claims.readClaim(issue);
    if (condition === "takeover") {
      const latest = await store.read(issue);
      if (!latest || !initialClaim) throw new Error("Missing fixture claim");
      const changed = {
        kind: "unsigned-host",
        repository,
        issue,
        record: {
          ...initialClaim.record,
          generation: "ad660139-4c12-44a0-bdb6-3fc62ca0d4cc",
        },
      };
      expect(await store.compareAndSwap(issue, latest.revision, JSON.stringify(changed))).toBe(
        true,
      );
      await expect(resumeCleanup()).rejects.toThrow("claim changed before pause recovery");
      expect(await claims.readClaim(issue)).toMatchObject({ record: changed.record });
      expect(agentManager.archiveSnapshot).not.toHaveBeenCalled();
      expect(chargeMutation).not.toHaveBeenCalled();
      expect((await state.read(projectId)).leases[issue]).toEqual(leaseBefore);
      return;
    }
    if (condition === "dirty") {
      const dirty = join(workspace.cwd, "unsaved.txt");
      await writeFile(dirty, "untouched");
      await expect(resumeCleanup()).rejects.toThrow("changes that could not be verified as saved");
      expect(git(["-C", workspace.cwd, "status", "--porcelain"])).toBe("?? unsaved.txt");
      expect(agentManager.closeAgent).not.toHaveBeenCalled();
      await rm(dirty);
    } else if (condition === "origin") {
      git([
        "-C",
        workspace.cwd,
        "remote",
        "set-url",
        "origin",
        "https://github.com/owner/changed.git",
      ]);
      await expect(resumeCleanup()).rejects.toThrow("worktree origin no longer matches Factory");
      git([
        "-C",
        workspace.cwd,
        "remote",
        "set-url",
        "origin",
        `https://github.com/${repository}.git`,
      ]);
    } else if (condition === "unproven stop") {
      stored.lastStatus = "idle";
      await expect(resumeCleanup()).rejects.toThrow("cannot prove the original Builder stopped");
      stored.lastStatus = "closed";
    } else {
      await expect(resumeCleanup()).rejects.toThrow("Lost ledger write");
      expect(await claims.readClaim(issue)).toMatchObject({ record: { released: true } });
    }
    expect((await state.read(projectId)).leases[issue]).toEqual(leaseBefore);
    if (condition !== "lost ledger write") {
      expect(await claims.readClaim(issue)).toEqual(initialClaim);
      expect(agentManager.archiveSnapshot).not.toHaveBeenCalled();
    }
    activeStore = createLeanStateStore(root);
    await expect(resumeCleanup()).resolves.toBeUndefined();
    const releasedClaim = await claims.readClaim(issue);
    expect(releasedClaim).toMatchObject({
      record: { released: true, generation: input.claimGeneration },
    });
    expect((await activeStore.read(projectId)).leases[issue].released).toBe(true);
    expect((await activeStore.read(projectId)).runners[runner.agentId].closedAt).toBe(
      now().toISOString(),
    );
    await expect(resumeCleanup()).resolves.toBeUndefined();
    expect(await claims.readClaim(issue)).toEqual(releasedClaim);
    expect(chargeMutation).toHaveBeenCalledOnce();
    expect(agentManager.archiveSnapshot).toHaveBeenCalledOnce();
    if (condition === "dirty") {
      expect(agentManager.closeAgent).toHaveBeenCalledExactlyOnceWith(runner.agentId, {
        onlyIfIdle: true,
      });
    } else {
      expect(agentManager.closeAgent).not.toHaveBeenCalled();
    }
  },
);
