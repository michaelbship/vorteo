import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { FactoryGitHub } from "../project/claims.js";
import { createBuilderIngress, createBuilderGitInvocation } from "./builder-ingress.js";
import { builderGitMethods, collectBuilderPublish } from "./builder-git-tools.js";
import { readBuilderPlanReply } from "./builder-runtime.js";
import { createLeanStateStore } from "./state.js";
import { LEAN_PROTOCOL_MAJOR } from "./types.js";

const branch = "factory/issue-1";
const ref = `refs/heads/${branch}`;
const repository = "fixture/rehearsal";
const remoteUrl = `https://github.com/${repository}.git`;
const installation = "fixture/host";
const agentId = "assigned-builder";
const planId = "1".repeat(64);
const now = () => new Date("2026-01-01T00:00:00Z");
const canary = "SYNTHETIC_PRIVATE_BUILDER_TEXT";
const protectedPath = "deploy/release.sh";
const renamedPath = "deploy/renamed.sh";
let root: string;

it("keeps a valid private plan request binding and refuses a malformed binding", () => {
  const plan = {
    issue: 1,
    planRequest: "2".repeat(64),
    approach: canary,
    tests: "run the fixture",
    risks: "fixture only",
    outOfScope: "other files",
    files: ["sample.txt"],
    heavy: false,
  };
  const reply = (body: object) => `FACTORY BUILDER PLAN\n${JSON.stringify(body)}`;
  expect(readBuilderPlanReply(reply(plan), 1)).toEqual(plan);
  expect(() => readBuilderPlanReply(reply({ ...plan, planRequest: canary }), 1)).toThrow();
});

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "c1-"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

function git(cwd: string, args: string[]): string {
  return execFileSync("/usr/bin/git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  }).trim();
}

async function fixture(approvedPaths: string[], policy: () => string[]) {
  const remote = join(root, "remote.git");
  const workspace = join(root, "workspace");
  const shim = join(root, "git");
  await mkdir(join(workspace, "deploy"), { recursive: true });
  git(root, ["init", "-q", "--bare", remote]);
  git(workspace, ["init", "-q", "-b", branch]);
  await writeFile(join(workspace, "sample.txt"), "original fixture contents\n");
  await writeFile(join(workspace, protectedPath), "synthetic release script\n");
  git(workspace, ["add", "."]);
  git(workspace, [
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.test",
    "commit",
    "-qm",
    "Fixture",
  ]);
  git(workspace, ["push", "-q", remote, ref]);
  const head = () => git(remote, ["rev-parse", ref]);
  const base = head();
  await writeFile(
    shim,
    `#!${process.execPath}
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
if (process.env.GH_TOKEN !== (args.includes("push") ? "fixture-viewer" : undefined)) process.exit(97);
if (args.some((arg) => arg.includes("://") && arg !== ${JSON.stringify(remoteUrl)})) process.exit(99);
const mapped = args.map((arg) => arg === ${JSON.stringify(remoteUrl)} ? ${JSON.stringify(remote)} : arg);
const result = spawnSync("/usr/bin/git", ["-c", "protocol.file.allow=always", ...mapped], { stdio: "inherit" });
process.exit(result.status ?? 98);
`,
    { mode: 0o700 },
  );
  vi.stubEnv("PATH", `${root}:/usr/bin:/bin`);
  vi.stubEnv("GH_TOKEN", undefined);
  const state = createLeanStateStore(root);
  await state.mutate("rehearsal", (ledger) => {
    const at = now().toISOString();
    ledger.runners[agentId] = {
      agentId,
      role: "lead",
      serverId: null,
      account: null,
      accountDefinition: null,
      providerType: "codex",
      openedAt: at,
      attempt: 1,
      issue: 1,
      closedAt: null,
      closeReason: null,
    };
    ledger.leases[1] = {
      issue: 1,
      branch,
      installation,
      renewedAt: at,
      expiresAt: "2026-01-02T00:00:00Z",
      seenUnchangedSince: at,
      protocol: LEAN_PROTOCOL_MAJOR,
      released: false,
    };
  });
  const posted: unknown[] = [];
  const authorizeGitPush = vi.fn(async () => "fixture-viewer");
  const github: FactoryGitHub = {
    async rest(method, route, body) {
      if (method === "GET" && route === `repos/${repository}/git/ref/heads/${branch}`) {
        return { status: 200, body: { ref, object: { sha: head() } } };
      }
      if (method === "GET" && route.startsWith(`repos/${repository}/pulls?`)) {
        return { status: 200, body: [] };
      }
      if (method !== "POST" || route !== `repos/${repository}/pulls`) {
        throw new Error(`Unexpected GitHub request ${method} ${route}`);
      }
      posted.push(body);
      const repo = { full_name: repository };
      return {
        status: 201,
        body: {
          number: 2,
          state: "open",
          head: { ref: branch, sha: head(), repo },
          base: { ref: "main", repo },
        },
      };
    },
  };
  const scope = {
    agentId,
    projectId: "rehearsal",
    workspaceId: "workspace",
    issue: 1,
    cwd: workspace,
  };
  const ingress = createBuilderIngress({
    socketRoot: root,
    async currentBinding() {
      return { ...scope, epoch: 1, planId, approvedPaths };
    },
    async runUploader({ socketPath, token, input, signal }) {
      const body = JSON.stringify(await collectBuilderPublish(workspace, input));
      await new Promise<void>((resolve, reject) => {
        const upload = request(
          {
            socketPath,
            path: "/upload",
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Length": Buffer.byteLength(body),
            },
            signal,
          },
          (response) => {
            response.resume();
            if (response.statusCode === 204) resolve();
            else reject(new Error("The fixture upload was refused."));
          },
        );
        upload.on("error", reject);
        upload.end(body);
      });
    },
    invokeGit: createBuilderGitInvocation(async () => ({
      projectId: scope.projectId,
      installation,
      repository,
      privateRoot: join(root, "private"),
      state,
      github,
      authorizeGitPush,
      now,
      async allowWrites() {
        return true;
      },
      async readAuthority() {
        return {
          workspaceId: scope.workspaceId,
          planId,
          approvedPaths,
          baseBranch: "main",
          protectedPaths: policy(),
        };
      },
    })),
  });
  await ingress.register(scope);
  return { ingress, remote, workspace, base, head, posted, authorizeGitPush };
}

it("uses daemon metadata even when a legacy Builder sends free text through the upload and PR ingress", async () => {
  const { ingress, remote, workspace, base, head, posted, authorizeGitPush } = await fixture(
    ["sample.txt"],
    () => [],
  );
  try {
    await writeFile(join(workspace, "sample.txt"), "approved synthetic source edit\n");
    const upload = { issue: 1, expectedHead: base, files: [{ kind: "write", path: "sample.txt" }] };
    const result = await ingress.invoke(agentId, builderGitMethods.publish, {
      ...upload,
      message: canary,
    });
    const publishedHead = head();
    expect(publishedHead).not.toBe(base);
    expect(git(remote, ["show", "-s", "--format=%B", publishedHead])).toBe(
      "Factory changes for issue #1",
    );
    expect(git(remote, ["show", `${publishedHead}:sample.txt`])).toBe(
      "approved synthetic source edit",
    );
    expect(await ingress.invoke(agentId, builderGitMethods.publish, upload)).toEqual(result);
    expect(authorizeGitPush).toHaveBeenCalledTimes(1);
    await ingress.invoke(agentId, builderGitMethods.openPullRequest, {
      issue: 1,
      expectedHead: publishedHead,
      title: canary,
      body: `${canary}\nCloses #999`,
    });
    expect(posted).toEqual([
      {
        title: "Factory changes for issue #1",
        body: `(AI Generated)\n\nFactory installation: ${installation}\n<!-- factory-claim v1 installation=${installation} branch=${branch} -->\nCloses #1`,
        head: branch,
        base: "main",
      },
    ]);
  } finally {
    ingress.close();
  }
});

it.each([true, false])(
  "leaves the remote intact when rename protection is present at binding or appears before push (%s)",
  async (protectedAtBind) => {
    let reads = 0;
    const policy = () => {
      reads += 1;
      return protectedAtBind || reads >= 3 ? [protectedPath] : [];
    };
    const { ingress, workspace, base, head, posted } = await fixture(
      [protectedPath, renamedPath],
      policy,
    );
    try {
      await writeFile(join(workspace, renamedPath), "synthetic release script\n");
      await expect(
        ingress.invoke(agentId, builderGitMethods.publish, {
          issue: 1,
          expectedHead: base,
          files: [
            { kind: "delete", path: protectedPath },
            { kind: "write", path: renamedPath },
          ],
        }),
      ).rejects.toThrow(/protected path/);
      expect(head()).toBe(base);
      expect(posted).toEqual([]);
      expect(reads).toBe(protectedAtBind ? 1 : 3);
    } finally {
      ingress.close();
    }
  },
);

it("refuses the full plan when the upload itself omits its protected file", async () => {
  const { ingress, workspace, base, head, posted } = await fixture(
    ["sample.txt", protectedPath],
    () => [protectedPath],
  );
  try {
    await writeFile(join(workspace, "sample.txt"), "otherwise allowed source edit\n");
    await expect(
      ingress.invoke(agentId, builderGitMethods.publish, {
        issue: 1,
        expectedHead: base,
        files: [{ kind: "write", path: "sample.txt" }],
      }),
    ).rejects.toThrow(/protected path/);
    expect(head()).toBe(base);
    expect(posted).toEqual([]);
  } finally {
    ingress.close();
  }
});
