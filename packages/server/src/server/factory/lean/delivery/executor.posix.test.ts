import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createDeliveryCheckout, createGitRunner } from "./adapters.js";
import { artifactFixture } from "./test-utils/artifact-fixture.js";

describe("delivery step adapters", () => {
  it("reads frozen artifact evidence without executing anything: a file whose name holds a newline", async () => {
    const { copy, before, deps, read } = await artifactFixture();
    await writeFile(path.join(copy, "dist", "a\nfile b - x"), "");
    const after = await read();
    if ("notStarted" in after) throw new Error(after.notStarted);
    expect(after.digest).not.toBe(before.digest);
    expect(after.dependencies?.target).toBe(deps);
    expect(after.dependencies?.lockfile).toBe(before.dependencies?.lockfile);
  });

  it("reads frozen artifact evidence without executing anything: a FIFO inside the copy", async () => {
    const { copy, read } = await artifactFixture();
    execFileSync("mkfifo", [path.join(copy, "dist", "pipe")]);
    expect(await read()).toHaveProperty("notStarted");
  });
});

interface RealRepo {
  root: string;
  pool: string;
  stable: string;
  remote: string;
  trunk: string;
  factory: string;
  git(cwd: string, ...args: string[]): string;
  write(cwd: string, file: string, text: string): void;
  commitAll(cwd: string, message: string): string;
}

const RECORD = "release-notes/betas.tsv";
const identity = { name: "Factory Test", email: "factory-test@example.invalid" };

async function realRepo(): Promise<RealRepo> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "lean-delivery-git-")));
  const home = path.join(root, "home");
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: identity.name,
    GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name,
    GIT_COMMITTER_EMAIL: identity.email,
  };
  function git(cwd: string, ...args: string[]): string {
    return execFileSync("git", ["-C", cwd, ...args], { env, encoding: "utf8" }).trim();
  }
  function write(cwd: string, file: string, text: string): void {
    const target = path.join(cwd, file);
    execFileSync("mkdir", ["-p", path.dirname(target)]);
    execFileSync("tee", [target], { input: text, stdio: ["pipe", "ignore", "inherit"] });
  }
  function commitAll(cwd: string, message: string): string {
    git(cwd, "add", "-A");
    git(cwd, "commit", "--quiet", "-m", message);
    return git(cwd, "rev-parse", "HEAD");
  }
  const remote = path.join(root, "remote.git");
  const trunk = path.join(root, "Syn3h");
  execFileSync("mkdir", ["-p", home]);
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", remote], { env });
  execFileSync("git", ["clone", "--quiet", remote, trunk], { env });
  write(trunk, RECORD, "# version\tcommit\nv1\taaaa\n");
  write(trunk, "src/game.ts", "export const game = 1;\n");
  commitAll(trunk, "Seed");
  git(trunk, "push", "--quiet", "origin", "HEAD:main");
  const stable = path.join(root, "stable-releases");
  execFileSync("mkdir", ["-p", stable]);
  const checkouts = path.join(root, "home", "factory", "lean", "delivery-checkouts", "mira");
  return {
    root,
    pool: path.join(checkouts, "repo.git"),
    stable,
    remote,
    trunk,
    factory: path.join(checkouts, "Syn3h-factory"),
    git,
    write,
    commitAll,
  };
}

function realCheckout(repo: RealRepo, links = [{ name: "Syn3h-stable", target: repo.stable }]) {
  const gitBinary = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const home = path.join(repo.root, "home");
  return createDeliveryCheckout({
    pool: repo.pool,
    path: repo.factory,
    links,
    remoteUrl: repo.remote,
    git: createGitRunner(gitBinary, { HOME: home, GIT_CONFIG_NOSYSTEM: "1" }),
    defaultBranch: "main",
    identity,
  });
}

interface RealCase {
  name: string;
  /** Changes the checkout or the remote after prepare; returns the head the records push expects. */
  change(repo: RealRepo, prepared: string): string;
  committed: boolean;
  /** Part of the refusal sentence, so a refusal for the wrong reason fails. */
  because?: string;
}

const appendRow = (repo: RealRepo) =>
  repo.write(repo.factory, RECORD, "# version\tcommit\nv1\taaaa\nv2\tbbbb\n");

const realCases: RealCase[] = [
  {
    name: "an appended row is committed and pushed fast-forward",
    change(repo, prepared) {
      appendRow(repo);
      return prepared;
    },
    committed: true,
  },
  {
    name: "an edited row is refused",
    change(repo, prepared) {
      repo.write(repo.factory, RECORD, "# version\tcommit\nv1\tzzzz\nv2\tbbbb\n");
      return prepared;
    },
    committed: false,
    because: "other than by appended rows",
  },
  {
    name: "a dirty source file is refused",
    change(repo, prepared) {
      appendRow(repo);
      repo.write(repo.factory, "src/game.ts", "export const game = 2;\n");
      return prepared;
    },
    committed: false,
    because: "not release records",
  },
  {
    name: "rows that changed upstream are refused",
    change(repo) {
      appendRow(repo);
      repo.git(repo.trunk, "pull", "--quiet", "origin", "main");
      repo.write(repo.trunk, RECORD, "# version\tcommit\nv1\taaaa\nv9\t9999\n");
      const upstream = repo.commitAll(repo.trunk, "Someone else's record");
      repo.git(repo.trunk, "push", "--quiet", "origin", "HEAD:main");
      return upstream;
    },
    committed: false,
    because: "changed on the default branch",
  },
  {
    name: "a stale expected head is refused by the fast-forward push",
    change(repo, prepared) {
      appendRow(repo);
      repo.git(repo.trunk, "pull", "--quiet", "origin", "main");
      repo.write(repo.trunk, "src/other.ts", "export const other = 1;\n");
      repo.commitAll(repo.trunk, "An unrelated merge");
      repo.git(repo.trunk, "push", "--quiet", "origin", "HEAD:main");
      return prepared;
    },
    committed: false,
    because: "push was rejected",
  },
];

describe("delivery checkout against real git", () => {
  it.each(realCases)("$name", async ({ change, committed, because }) => {
    const repo = await realRepo();
    const checkout = realCheckout(repo);
    const base = repo.git(repo.remote, "rev-parse", "main");
    const prepared = await checkout.prepare({ commit: base, records: [RECORD], importTags: [] });
    expect(prepared).toEqual({ head: base });
    expect(repo.git(repo.factory, "rev-parse", "--path-format=absolute", "--git-common-dir")).toBe(
      repo.pool,
    );
    expect(await realpath(path.join(path.dirname(repo.factory), "Syn3h-stable"))).toBe(repo.stable);
    const trunkHead = repo.git(repo.trunk, "rev-parse", "HEAD");
    void trunkHead;

    const expectedHead = change(repo, base);
    const remoteBefore = repo.git(repo.remote, "rev-parse", "main");
    const result = await checkout.commitRecords({
      base,
      expectedHead,
      records: [RECORD],
      message: "Record Factory release v2 (run-1)",
      authorizePush: async () => true,
    });
    const remoteAfter = repo.git(repo.remote, "rev-parse", "main");

    if (!committed) {
      expect(result).toEqual({ refused: expect.stringContaining(because ?? "") });
      expect(repo.git(repo.trunk, "status", "--porcelain")).toBe("");
      expect(remoteAfter).toBe(remoteBefore);
      return;
    }
    expect(result).toEqual({ commit: remoteAfter, parent: base, paths: [RECORD] });
    expect(repo.git(repo.remote, "rev-parse", "main^")).toBe(base);
    expect(repo.git(repo.remote, "diff-tree", "--no-commit-id", "--name-only", "-r", "main")).toBe(
      RECORD,
    );
    expect(repo.git(repo.remote, "show", `main:${RECORD}`)).toBe(
      "# version\tcommit\nv1\taaaa\nv2\tbbbb",
    );

    // The rows are upstream now, so the next prepare may discard them and move on.
    const next = await checkout.prepare({ commit: remoteAfter, records: [RECORD], importTags: [] });
    expect(next).toEqual({ head: remoteAfter });
    expect(repo.git(repo.factory, "status", "--porcelain")).toBe("");
  });

  it("refuses an existing directory that is not this repository's worktree and leaves it alone", async () => {
    const repo = await realRepo();
    execFileSync("mkdir", ["-p", path.dirname(repo.factory)]);
    execFileSync("git", ["init", "--quiet", repo.factory]);
    const before = readdirSyncNames(repo.factory);
    const prepared = await realCheckout(repo).prepare({
      commit: repo.git(repo.remote, "rev-parse", "main"),
      records: [RECORD],
      importTags: [],
    });
    expect(prepared).toHaveProperty("notStarted");
    expect(readdirSyncNames(repo.factory)).toEqual(before);
  });

  it.each([
    { name: "a link to another directory", existing: "other-link" },
    { name: "a real directory where the link belongs", existing: "directory" },
  ] as const)("refuses $name and leaves it in place", async ({ existing }) => {
    const repo = await realRepo();
    const beside = path.join(path.dirname(repo.factory), "Syn3h-stable");
    execFileSync("mkdir", ["-p", path.dirname(repo.factory)]);
    if (existing === "other-link") await symlink(repo.root, beside, "dir");
    else execFileSync("mkdir", ["-p", beside]);
    const before = existing === "other-link" ? await realpath(beside) : "directory";
    const prepared = await realCheckout(repo).prepare({
      commit: repo.git(repo.remote, "rev-parse", "main"),
      records: [RECORD],
      importTags: [],
    });
    expect(prepared).toEqual({ notStarted: expect.stringContaining("Syn3h-stable") });
    const after = existing === "other-link" ? await realpath(beside) : "directory";
    expect(after).toBe(before);
  });

  it("refuses a link target reached through another symlink", async () => {
    const repo = await realRepo();
    const chained = path.join(repo.root, "chained-stable");
    await symlink(repo.stable, chained, "dir");
    const prepared = await realCheckout(repo, [{ name: "Syn3h-stable", target: chained }]).prepare({
      commit: repo.git(repo.remote, "rev-parse", "main"),
      records: [RECORD],
      importTags: [],
    });
    expect(prepared).toEqual({ notStarted: expect.stringContaining("its own real path") });
  });

  it.each([
    { name: "a new tag is pushed atomically", remoteHasOther: false, published: true },
    {
      name: "a tag the origin holds on another object is refused",
      remoteHasOther: true,
      published: false,
    },
  ])("publishes tags without force: $name", async ({ remoteHasOther, published }) => {
    const repo = await realRepo();
    const checkout = realCheckout(repo);
    const base = repo.git(repo.remote, "rev-parse", "main");
    await checkout.prepare({ commit: base, records: [RECORD], importTags: [] });
    if (remoteHasOther) {
      repo.write(repo.trunk, "src/other.ts", "export const other = 1;\n");
      const other = repo.commitAll(repo.trunk, "Other");
      repo.git(repo.trunk, "push", "--quiet", "origin", `${other}:refs/tags/release-136`);
    }
    repo.git(repo.factory, "tag", "release-136", base);
    const before = repo.git(repo.remote, "for-each-ref", "refs/tags");
    const result = await checkout.pushTags({
      names: ["release-136"],
      authorizePush: async () => true,
    });
    const after = repo.git(repo.remote, "for-each-ref", "refs/tags");
    if (!published) {
      expect(result).toHaveProperty("refused");
      expect(after).toBe(before);
      return;
    }
    expect(result).toEqual({ pushed: [{ name: "release-136", object: base }] });
    expect(repo.git(repo.remote, "rev-parse", "refs/tags/release-136")).toBe(base);
  });

  it("imports origin release tags but never lets one retarget a local tag", async () => {
    const repo = await realRepo();
    const base = repo.git(repo.remote, "rev-parse", "main");
    repo.git(repo.trunk, "push", "--quiet", "origin", `${base}:refs/tags/release-135`);
    const checkout = realCheckout(repo);
    const first = await checkout.prepare({
      commit: base,
      records: [RECORD],
      importTags: ["release-*"],
    });
    expect(first).toEqual({ head: base });
    expect(repo.git(repo.factory, "rev-parse", "refs/tags/release-135")).toBe(base);

    repo.write(repo.trunk, "src/other.ts", "export const other = 1;\n");
    const other = repo.commitAll(repo.trunk, "Other");
    repo.git(repo.trunk, "push", "--quiet", "--force", "origin", `${other}:refs/tags/release-135`);
    const second = await checkout.prepare({
      commit: base,
      records: [RECORD],
      importTags: ["release-*"],
    });
    expect(second).toEqual({ notStarted: expect.stringContaining("release-*") });
    expect(repo.git(repo.factory, "rev-parse", "refs/tags/release-135")).toBe(base);
  });
});

function readdirSyncNames(dir: string): string[] {
  return execFileSync("ls", ["-A", dir], { encoding: "utf8" }).trim().split("\n");
}
