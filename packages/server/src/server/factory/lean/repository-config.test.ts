import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { FACTORY_CONFIG_PATH, factoryLeanConfigPropose } from "@getpaseo/server/factory-lean";
import type { OwnerPolicyGitHub } from "./github-client.js";
import { createLeanOwnerIngress } from "./owner-ingress.js";
import { createLeanHandlers } from "./handlers.js";
import { ProjectFactoryStateStore, projectFactoryStatePath } from "../project/state.js";
import { proposeRepositoryConfig, readSetupRegistry } from "./repository-config.js";

const repository = "acme/app";
const base = "a".repeat(40);
const baseTree = "b".repeat(40);
const proposalTree = "c".repeat(40);
const proposalSha = "d".repeat(40);
const api = `repos/${repository}`;
const head = { repository, branch: "main", commit: base };
const content = '{"schema":"vorteo-factory","version":1,"mode":"lean"}';

it.each(["response lost", "head moved after POST"] as const)(
  "recovers an owner proposal when %s",
  async (outcome) => {
    let ref: string | null = null;
    let pullRequests = 0;
    let treeWrites = 0;
    let defaultBranch = "main";
    const directory = "e".repeat(40);
    const blob = createHash("sha1")
      .update(`blob ${Buffer.byteLength(content)}\0`)
      .update(content)
      .digest("hex");
    async function get(route: string) {
      if (route === api)
        return { status: 200, body: { full_name: repository, default_branch: defaultBranch } };
      if (route === `${api}/git/ref/heads/${defaultBranch}`)
        return {
          status: 200,
          body: { ref: `refs/heads/${defaultBranch}`, object: { type: "commit", sha: base } },
        };
      if (route === `${api}/git/commits/${base}`)
        return { status: 200, body: { sha: base, tree: { sha: baseTree } } };
      if (route === `${api}/git/trees/${baseTree}`)
        return { status: 200, body: { sha: baseTree, truncated: false, tree: [] } };
      if (route === `${api}/git/trees/${proposalTree}`)
        return {
          status: 200,
          body: {
            sha: proposalTree,
            truncated: false,
            tree: [{ path: ".github", type: "tree", mode: "040000", sha: directory }],
          },
        };
      if (route === `${api}/git/trees/${directory}`)
        return {
          status: 200,
          body: {
            sha: directory,
            truncated: false,
            tree: [{ path: "vorteo-factory.json", type: "blob", mode: "100644", sha: blob }],
          },
        };
      if (route === `${api}/git/blobs/${blob}`)
        return {
          status: 200,
          body: {
            sha: blob,
            encoding: "base64",
            content: Buffer.from(content).toString("base64"),
          },
        };
      if (route === `${api}/git/commits/${proposalSha}`)
        return {
          status: 200,
          body: { sha: proposalSha, tree: { sha: proposalTree }, parents: [{ sha: base }] },
        };
      if (route.startsWith(`${api}/git/ref/heads/vorteo/factory-policy-`))
        return ref === null
          ? { status: 404, body: null }
          : { status: 200, body: { ref, object: { type: "commit", sha: proposalSha } } };
      if (route.startsWith(`${api}/pulls?`))
        return {
          status: 200,
          body: pullRequests
            ? [
                {
                  number: 42,
                  state: "open",
                  head: { sha: outcome === "response lost" ? proposalSha : base },
                  base: { repo: { full_name: repository } },
                },
              ]
            : [],
        };
      throw new Error(`Unexpected GitHub GET ${route}`);
    }
    const github: OwnerPolicyGitHub = {
      async openPolicyPullRequest(body, verifyTip) {
        await verifyTip(this);
        expect(body).toMatchObject({ head: ref?.slice("refs/heads/".length), base: "main" });
        pullRequests += 1;
        if (outcome === "response lost")
          throw new Error("response lost after opening the pull request");
        return {
          status: 201,
          body: {
            number: 42,
            state: "open",
            head: { sha: base },
            base: { repo: { full_name: repository } },
          },
        };
      },
      async rest(method, route, body) {
        if (method === "GET") return get(route);
        if (method === "POST" && route === `${api}/git/trees`) {
          treeWrites += 1;
          expect(body).toEqual({
            base_tree: baseTree,
            tree: [{ path: FACTORY_CONFIG_PATH, mode: "100644", type: "blob", content }],
          });
          return { status: 201, body: { sha: proposalTree } };
        }
        if (method === "POST" && route === `${api}/git/commits`) {
          expect(body).toMatchObject({ parents: [base], tree: proposalTree });
          return { status: 201, body: { sha: proposalSha } };
        }
        if (method === "POST" && route === `${api}/git/refs`) {
          expect(ref).toBeNull();
          expect(body).toMatchObject({ sha: proposalSha });
          ref = `refs/heads/${String(routeFromBody(body))}`;
          return { status: 201, body: null };
        }
        throw new Error(`Unexpected GitHub request ${method} ${route}`);
      },
    };
    const input = { baseCommit: base, content };
    const proposal = proposeRepositoryConfig(github, head, input);
    const link = { pullRequest: 42, url: "https://github.com/acme/app/pull/42" };
    if (outcome === "response lost") {
      await expect(proposal).rejects.toThrow("response lost");
      await expect(proposeRepositoryConfig(github, head, input)).resolves.toEqual(link);
    } else {
      const result = factoryLeanConfigPropose.output.parse(await proposal);
      expect(result).toEqual({
        ...link,
        repository,
        refused: expect.stringContaining("GitHub created a pull request"),
      });
      await expect(proposeRepositoryConfig(github, head, input)).resolves.toEqual({
        ...link,
        repository,
        refused: expect.stringContaining("previous Factory proposal"),
      });
    }
    await expect(
      proposeRepositoryConfig(github, { ...head, commit: proposalSha }, input),
    ).resolves.toMatchObject({ refused: expect.stringContaining("branch moved") });
    defaultBranch = "replacement";
    ref = null;
    await expect(proposeRepositoryConfig(github, head, input)).resolves.toMatchObject({
      refused: expect.stringContaining("branch moved"),
    });
    expect(treeWrites).toBe(1);
    expect(pullRequests).toBe(1);
  },
);

function routeFromBody(body: unknown) {
  if (!body || typeof body !== "object" || !("ref" in body) || typeof body.ref !== "string")
    throw new Error("Missing ref");
  return body.ref.slice("refs/heads/".length);
}

it("requires verified installation owner ingress before reaching the proposal port on an off project", async () => {
  let writes = 0;
  const handlers = createLeanHandlers(() => null, undefined, {
    ownerIngressReady: async () => true,
    async proposeSetupConfig() {
      writes += 1;
      return { pullRequest: 42, url: "https://github.com/acme/app/pull/42" };
    },
  });
  const method = factoryLeanConfigPropose.name;
  const input = { projectId: "prj_app", baseCommit: base, content };
  await expect(
    handlers.invokeSocket(method, input, { principalId: "owner", credential: "password" }),
  ).rejects.toMatchObject({ code: "factory_owner_only" });
  await expect(handlers.invokeAgent("agent", method, input)).rejects.toThrow();
  const installationId = "00000000-0000-4000-8000-000000000042";
  let unlocked = false;
  const ingress = createLeanOwnerIngress({
    installationId,
    serverId: "srv",
    localOrigins: new Set(),
    sessions: { expiresAt: () => (unlocked ? "2099-01-01T00:00:00.000Z" : null) },
    handlers,
  });
  const envelope = { installationId, serverId: "srv", action: { method, input } };
  const authorization = "Bearer " + "a".repeat(43);
  await expect(ingress(authorization, envelope)).resolves.toMatchObject({ status: 401 });
  expect(writes).toBe(0);
  unlocked = true;
  await expect(ingress(authorization, envelope)).resolves.toMatchObject({
    status: 200,
    body: { output: { pullRequest: 42 } },
  });
  expect(writes).toBe(1);
});

it("distinguishes a fresh install from known-empty, missing-with-history and damaged registries", async () => {
  const home = await mkdtemp(join(tmpdir(), "factory-setup-state-"));
  const statePath = projectFactoryStatePath(home);
  const store = new ProjectFactoryStateStore(statePath);
  try {
    await expect(readSetupRegistry(home, store)).resolves.toBeNull();
    await expect(readSetupRegistry(home, store, async () => true)).rejects.toThrow(
      "prior Factory data",
    );

    await mkdir(join(home, "factory"), { recursive: true });
    await store.mutate(() => {});
    await expect(readSetupRegistry(home, store)).resolves.toEqual({
      schemaVersion: 1,
      projects: {},
    });

    await writeFile(statePath, "{invalid");
    await expect(readSetupRegistry(home, store)).rejects.toThrow();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
