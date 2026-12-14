import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { FACTORY_CONFIG_PATH } from "@getpaseo/server/factory-lean";
import { z } from "zod";
import type { OwnerPolicyGitHub } from "./github-client.js";
import type { FactoryGitHub } from "../project/claims.js";
import type { ProjectFactoryStateStore } from "../project/state.js";
import { isRunnerRepository } from "./runner-workspaces.js";

const gitSha = z.string().regex(/^[a-f0-9]{40}$/u);
const gitTree = z.object({
  sha: gitSha,
  truncated: z.literal(false),
  tree: z.array(z.object({ path: z.string(), mode: z.string(), type: z.string(), sha: gitSha })),
});

interface RepositoryHead {
  repository: string;
  branch: string;
  commit: string;
}

const commitSchema = z.object({
  sha: gitSha,
  tree: z.object({ sha: gitSha }),
  parents: z.array(z.object({ sha: gitSha })).optional(),
});
const refSchema = z.object({
  ref: z.string(),
  object: z.object({ type: z.literal("commit"), sha: gitSha }),
});
const proposalSchema = z.object({
  number: z.number().int().positive(),
  state: z.enum(["open", "closed"]),
  head: z.object({ sha: gitSha }),
  base: z.object({ repo: z.object({ full_name: z.string() }) }).optional(),
});

async function read<T>(
  github: FactoryGitHub,
  repository: string,
  path: string,
  schema: z.ZodType<T>,
): Promise<T> {
  const result = await github.rest("GET", `repos/${repository}${path}`);
  if (result.status !== 200) throw new Error("Factory could not read the owner configuration.");
  return schema.parse(result.body);
}

export async function repositoryConfigHead(
  github: FactoryGitHub,
  repository: string,
): Promise<RepositoryHead> {
  if (!isRunnerRepository(repository)) throw new Error("Invalid Factory repository.");
  const info = await read(
    github,
    repository,
    "",
    z.object({ full_name: z.string(), default_branch: z.string().min(1) }),
  );
  if (info.full_name.toLowerCase() !== repository.toLowerCase())
    throw new Error("Factory could not verify the configuration repository.");
  const branch = info.default_branch;
  const encoded = branch.split("/").map(encodeURIComponent).join("/");
  const ref = await read(github, repository, `/git/ref/heads/${encoded}`, refSchema);
  if (ref.ref !== `refs/heads/${branch}`)
    throw new Error("Factory could not verify the configuration branch.");
  return { repository: info.full_name, branch, commit: ref.object.sha };
}

export async function readRepositoryConfig(github: FactoryGitHub, head: RepositoryHead) {
  const { repository, commit } = head;
  const pointer = await read(github, repository, `/git/commits/${commit}`, commitSchema);
  if (pointer.sha !== commit) throw new Error("Factory could not verify the configuration commit.");
  async function treeEntry(sha: string, path: string, type: string, mode: string) {
    const tree = await read(github, repository, `/git/trees/${sha}`, gitTree);
    const matches = tree.tree.filter((entry) => entry.path === path);
    const entry = matches[0];
    if (
      tree.sha !== sha ||
      matches.length > 1 ||
      (entry && (entry.type !== type || entry.mode !== mode))
    ) {
      throw new Error("Factory could not verify the owner configuration tree.");
    }
    return entry?.sha;
  }
  const tree = pointer.tree.sha;
  const directory = await treeEntry(tree, ".github", "tree", "040000");
  const blob = directory && (await treeEntry(directory, "vorteo-factory.json", "blob", "100644"));
  if (!blob) return { tree, file: null };
  const data = await read(
    github,
    repository,
    `/git/blobs/${blob}`,
    z.object({ sha: z.literal(blob), encoding: z.literal("base64"), content: z.string() }),
  );
  const bytes = Buffer.from(data.content, "base64");
  if (createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex") !== blob)
    throw new Error("Factory could not verify the owner configuration bytes.");
  return { tree, file: bytes.toString("utf8") };
}

function samePolicyHead(left: RepositoryHead, right: RepositoryHead): boolean {
  return (
    left.repository === right.repository &&
    left.branch === right.branch &&
    left.commit === right.commit
  );
}

async function verifiedProposalRef(
  github: FactoryGitHub,
  head: RepositoryHead,
  proposal: string,
  content: string,
  baseTree: string,
): Promise<string | null> {
  const { repository } = head;
  const fullRef = `refs/heads/${proposal}`;
  const ref = await github.rest("GET", `repos/${repository}/git/ref/heads/${proposal}`);
  if (ref.status === 404) return null;
  if (ref.status !== 200) throw new Error("GitHub could not verify the Factory policy branch.");
  const current = refSchema.parse(ref.body);
  const sha = current.object.sha;
  const change = await read(github, repository, `/git/commits/${sha}`, commitSchema);
  if (
    current.ref !== fullRef ||
    change.sha !== sha ||
    change.parents?.length !== 1 ||
    change.parents[0].sha !== head.commit
  )
    throw new Error("The Factory proposal branch changed. Inspect it on GitHub.");
  const snapshot = await readRepositoryConfig(github, { ...head, commit: sha });
  if (snapshot.file !== content)
    throw new Error("The Factory proposal content changed. Inspect it on GitHub.");

  async function siblings(treeSha: string, except: string) {
    const node = await read(github, repository, `/git/trees/${treeSha}`, gitTree);
    if (node.sha !== treeSha) throw new Error("Factory could not verify the proposal tree.");
    const entry = node.tree.find(({ path }) => path === except);
    const other = node.tree.filter(({ path }) => path !== except);
    return { entry, other: JSON.stringify(other.sort((a, b) => a.path.localeCompare(b.path))) };
  }
  const [before, after] = await Promise.all([
    siblings(baseTree, ".github"),
    siblings(snapshot.tree, ".github"),
  ]);
  if (before.other !== after.other || !after.entry)
    throw new Error("The Factory proposal contains changes outside policy.");
  const newDirectory = await siblings(after.entry.sha, "vorteo-factory.json");
  const oldDirectory = before.entry
    ? await siblings(before.entry.sha, "vorteo-factory.json")
    : null;
  if (newDirectory.other !== (oldDirectory?.other ?? "[]"))
    throw new Error("The Factory proposal contains changes outside policy.");
  return sha;
}

async function createProposalRef(
  github: FactoryGitHub,
  head: RepositoryHead,
  proposal: string,
  baseTree: string,
  content: string,
) {
  const { repository, commit } = head;
  const tree = await github.rest("POST", `repos/${repository}/git/trees`, {
    base_tree: baseTree,
    tree: [{ path: FACTORY_CONFIG_PATH, mode: "100644", type: "blob", content }],
  });
  if (tree.status !== 201) throw new Error("GitHub could not prepare the Factory policy tree.");
  const expectedTree = z.object({ sha: gitSha }).parse(tree.body).sha;
  const change = await github.rest("POST", `repos/${repository}/git/commits`, {
    message: "Propose Factory repository policy",
    parents: [commit],
    tree: expectedTree,
  });
  if (change.status !== 201) throw new Error("GitHub could not prepare the Factory policy commit.");
  const sha = z.object({ sha: gitSha }).parse(change.body).sha;
  const created = await github.rest("POST", `repos/${repository}/git/refs`, {
    ref: `refs/heads/${proposal}`,
    sha,
  });
  if (created.status !== 201 && created.status !== 422)
    throw new Error("GitHub could not create the Factory policy branch.");
  return verifiedProposalRef(github, head, proposal, content, baseTree);
}

class PolicyProposalChanged extends Error {}

async function requireCurrentProposalTip(
  reader: FactoryGitHub,
  head: RepositoryHead,
  proposal: string,
  sha: string,
): Promise<void> {
  if (!samePolicyHead(await repositoryConfigHead(reader, head.repository), head))
    throw new PolicyProposalChanged("The default branch moved. Reload Factory policy.");
  const ref = await reader.rest("GET", `repos/${head.repository}/git/ref/heads/${proposal}`);
  const current = refSchema.safeParse(ref.body);
  if (
    ref.status !== 200 ||
    !current.success ||
    current.data.ref !== `refs/heads/${proposal}` ||
    current.data.object.sha !== sha
  )
    throw new PolicyProposalChanged(
      "The proposal branch moved before GitHub created the pull request. Inspect the branch before retrying.",
    );
}

export async function proposeRepositoryConfig(
  github: OwnerPolicyGitHub,
  head: RepositoryHead,
  input: { baseCommit: string; content: string },
) {
  const { repository, branch, commit } = head;
  const { content, baseCommit } = input;
  if (commit !== baseCommit) return { refused: "The default branch moved. Reload Factory policy." };
  const snapshot = await readRepositoryConfig(github, head);
  if (snapshot.file === content)
    return { refused: "Factory policy already matches this proposal." };

  // A retry after an uncertain response finds the same branch, commit and pull request.
  const key = createHash("sha256")
    .update(branch)
    .update("\0")
    .update(commit)
    .update(content)
    .digest("hex");
  const proposal = `vorteo/factory-policy-${key}`;
  let sha = await verifiedProposalRef(github, head, proposal, content, snapshot.tree);
  if (sha === null) {
    if (!samePolicyHead(await repositoryConfigHead(github, repository), head))
      return { refused: "The default branch moved. Reload Factory policy." };
    sha = await createProposalRef(github, head, proposal, snapshot.tree, content);
    if (sha === null) throw new Error("GitHub could not verify the Factory policy branch.");
  }

  const pullsPath = `repos/${repository}/pulls`;
  const query = new URLSearchParams({
    state: "all",
    head: `${repository.split("/")[0]}:${proposal}`,
    base: branch,
  });
  async function existing() {
    const result = await github.rest("GET", `${pullsPath}?${query}`);
    if (result.status !== 200) throw new Error("GitHub could not check for an existing proposal.");
    const [prior, ...others] = z.array(proposalSchema).parse(result.body);
    if (!prior) return null;
    const refused = "A previous Factory proposal exists. Inspect it on GitHub.";
    if (others.length) return { refused };
    if (prior.head.sha !== sha || prior.state !== "open") return proposalInspection(prior, refused);
    return proposalResult(prior.number);
  }
  function proposalResult(number: number) {
    return { pullRequest: number, url: `https://github.com/${repository}/pull/${number}` };
  }
  function proposalInspection(pull: z.output<typeof proposalSchema>, refused: string) {
    if (pull.base?.repo.full_name.toLowerCase() === repository.toLowerCase())
      return { refused, repository, ...proposalResult(pull.number) };
    return { refused };
  }

  const prior = await existing();
  if (prior) return prior;
  if (!samePolicyHead(await repositoryConfigHead(github, repository), head))
    return { refused: "The default branch moved. Reload Factory policy." };
  try {
    const opened = await github.openPolicyPullRequest(
      {
        head: proposal,
        base: branch,
        title: "Propose Factory repository policy",
        body: "(AI Generated)\n\nReview the proposed Factory policy before merging.",
      },
      (reader) => requireCurrentProposalTip(reader, head, proposal, sha),
    );
    if (opened.status === 201) {
      const pull = proposalSchema.parse(opened.body);
      if (pull.head.sha === sha) return proposalResult(pull.number);
      const refused =
        "GitHub created a pull request after the proposal head moved. Inspect the pull request before merging.";
      return proposalInspection(pull, refused);
    }
    if (opened.status === 422) {
      const concurrent = await existing();
      if (concurrent) return concurrent;
    }
    throw new Error("GitHub could not open the Factory policy pull request.");
  } catch (error) {
    if (error instanceof PolicyProposalChanged) return { refused: error.message };
    throw error;
  }
}

export async function readSetupRegistry(
  home: string,
  store: Pick<ProjectFactoryStateStore, "readExisting">,
  hasFactoryWorkspaces?: () => Promise<boolean>,
) {
  const registry = await store.readExisting();
  if (registry) return registry;

  const recovery =
    "Factory state is missing but prior Factory data exists. Recover the Factory state before setup.";
  if (await hasFactoryWorkspaces?.()) throw new Error(recovery);
  for (const name of ["lean", "lean-host-publishers"]) {
    try {
      const entries = await readdir(join(home, "factory", name), {
        recursive: true,
        withFileTypes: true,
      });
      if (entries.some((entry) => !entry.isDirectory())) throw new Error(recovery);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return null;
}
