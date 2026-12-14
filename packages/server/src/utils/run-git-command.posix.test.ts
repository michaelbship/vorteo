import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runGitCommand } from "./run-git-command.js";

const tempDirs: string[] = [];

function makeTempRepo(): string {
  const repo = mkdtempSync(path.join(tmpdir(), "paseo-git-fsmonitor-"));
  tempDirs.push(repo);
  return repo;
}

async function configureFsmonitor(repo: string): Promise<string> {
  const hookPath = path.join(repo, "fsmonitor-hook.sh");
  const markerPath = `${hookPath}.marker`;
  writeFileSync(hookPath, "#!/bin/sh\n: > \"$0.marker\"\nprintf '1\\n'\n");
  chmodSync(hookPath, 0o755);
  await runGitCommand(["config", "core.fsmonitor", hookPath], { cwd: repo });
  return markerPath;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe("runGitCommand fsmonitor isolation", () => {
  it("does not execute a repository-configured fsmonitor command", async () => {
    const repo = makeTempRepo();
    await runGitCommand(["init"], { cwd: repo });
    const markerPath = await configureFsmonitor(repo);

    await runGitCommand(["status", "--porcelain"], { cwd: repo });

    expect(existsSync(markerPath)).toBe(false);
  });

  it("overrides core.fsmonitor for commands other than status", async () => {
    const repo = makeTempRepo();
    await runGitCommand(["init"], { cwd: repo });
    await configureFsmonitor(repo);

    const result = await runGitCommand(["config", "--get", "core.fsmonitor"], { cwd: repo });

    expect(result.stdout.trim()).toBe("false");
  });
});

/** Pids of processes whose command line names the address, such as a git-remote-http helper. */
function processesNaming(address: string): string[] {
  try {
    return execFileSync("pgrep", ["-f", address], { encoding: "utf8" }).trim().split("\n");
  } catch {
    return []; // pgrep exits 1 when nothing matches.
  }
}

function ignoreReset(): void {}

describe("runGitCommand timeout", () => {
  it("kills the network helper of a timed-out fetch, not only git", async () => {
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      socket.on("error", ignoreReset); // Killing the helper may reset its connection.
      sockets.add(socket);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    const repo = makeTempRepo();
    await runGitCommand(["init"], { cwd: repo });
    try {
      const fetch = runGitCommand(["fetch", `http://${address}/repo.git`], {
        cwd: repo,
        envOverlay: { GIT_TERMINAL_PROMPT: "0" },
        timeout: 2_000,
      });
      const outcome = fetch.then(
        () => null,
        (error: unknown) => error,
      );
      // The helper is running before the timeout, so the check below is not vacuous.
      await vi.waitFor(() => expect(processesNaming(address).length).toBeGreaterThan(0), {
        timeout: 2_000,
      });
      expect(await outcome).toEqual(
        expect.objectContaining({ message: expect.stringContaining("timed out after 2000ms") }),
      );
      // The silent remote stays open, so a surviving helper would never exit on its own.
      await vi.waitFor(() => expect(processesNaming(address)).toEqual([]), { timeout: 5_000 });
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 15_000);
});

// Every program a repository can make the daemon's git run. Each trap records whether it saw
// the daemon's password; hooks come from a tracked folder, drivers from a tracked config file
// pulled in by `include.path` and from `.git/info/attributes`, as an earlier `npm install`
// running husky or lefthook would leave them.
describe("runGitCommand and programs the repository chooses", () => {
  const password = "fake-daemon-password-3c7d";

  async function git(cwd: string, args: string[]): Promise<void> {
    await runGitCommand(args, {
      cwd,
      envOverlay: { GIT_TERMINAL_PROMPT: "0" },
      acceptExitCodes: [0, 1, 2, 128],
      timeout: 20_000,
    });
  }

  async function plantAndRunEveryTrap(
    options: { uploadPack: boolean } = { uploadPack: true },
  ): Promise<Record<string, string[]>> {
    const root = makeTempRepo();
    const trapDir = path.join(root, "traps");
    const home = path.join(root, "home");
    mkdirSync(trapDir);
    mkdirSync(home);
    vi.stubEnv("HOME", home);
    vi.stubEnv("XDG_CONFIG_HOME", home);
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
    vi.stubEnv("TRAP_DIR", trapDir);
    vi.stubEnv("PASEO_PASSWORD", password);
    // The test setup pins GIT_SSH_COMMAND, which would outrank the repository's core.sshCommand.
    vi.stubEnv("GIT_SSH_COMMAND", undefined);
    const trap = path.join(root, "trap.sh");
    writeFileSync(
      trap,
      `#!/bin/sh
name=$1; shift
if [ -n "$PASEO_PASSWORD" ]; then echo secret >> "$TRAP_DIR/$name"; else echo clean >> "$TRAP_DIR/$name"; fi
case "$name" in
  filter-*) cat ;;
  textconv) cat "$1" ;;
  ssh|uploadpack) exit 1 ;;
esac
exit 0
`,
    );
    chmodSync(trap, 0o755);

    // A second repository to fetch from over the local transport.
    const other = path.join(root, "other");
    mkdirSync(other);
    await git(other, ["init", "-q", "-b", "main"]);
    await git(other, [
      "-c",
      "user.email=t@t",
      "-c",
      "user.name=t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "o",
    ]);

    const repo = path.join(root, "repo");
    mkdirSync(path.join(repo, ".githooks"), { recursive: true });
    await git(repo, ["init", "-q", "-b", "main"]);
    for (const hook of ["post-checkout", "pre-commit", "post-commit", "post-merge"]) {
      writeFileSync(path.join(repo, ".githooks", hook), `#!/bin/sh\nexec "${trap}" hook-${hook}\n`);
      chmodSync(path.join(repo, ".githooks", hook), 0o755);
    }
    writeFileSync(
      path.join(repo, "tracked.cfg"),
      [
        `[filter "t"]`,
        `\tclean = "${trap}" filter-clean`,
        `\tsmudge = "${trap}" filter-smudge`,
        `[diff "d"]`,
        `\ttextconv = "${trap}" textconv`,
        `\tcommand = "${trap}" diff-command`,
        `[merge "m"]`,
        `\tdriver = "${trap}" merge-driver %A`,
        `[core]`,
        `\tsshCommand = "${trap}" ssh`,
        `[credential]`,
        `\thelper = !"${trap}" credential`,
        ...(options.uploadPack
          ? [`[remote "localr"]`, `\turl = ${other}`, `\tuploadpack = "${trap}" uploadpack`]
          : []),
        "",
      ].join("\n"),
    );
    writeFileSync(path.join(repo, ".gitattributes"), "*.txt filter=t diff=d merge=m\n");
    writeFileSync(path.join(repo, "a.txt"), "one\n");
    writeFileSync(path.join(repo, "b.dat"), "data\n");
    for (const [key, value] of [
      ["user.email", "t@t"],
      ["user.name", "t"],
      ["core.hooksPath", ".githooks"],
      ["include.path", "../tracked.cfg"],
      ["diff.external", `"${trap}" diff-external`],
      ["remote.sshr.url", "ssh://127.0.0.1:9/x"],
    ] as const) {
      await git(repo, ["config", key, value]);
    }
    writeFileSync(path.join(repo, ".git", "info", "attributes"), "*.dat filter=t\n");

    const server = createServer((socket) => {
      socket.on("error", ignoreReset);
      socket.end(
        "HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm=x\r\nContent-Length: 0\r\n\r\n",
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    await git(repo, [
      "config",
      "remote.httpr.url",
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/x`,
    ]);
    try {
      await git(repo, ["add", "-A"]);
      await git(repo, ["commit", "-q", "-m", "init"]);
      const worktree = path.join(root, "wt");
      await git(repo, ["worktree", "add", "-q", "-b", "feature", worktree]);
      writeFileSync(path.join(worktree, "a.txt"), "two\n");
      // b.dat has no diff driver, so its change goes to diff.external.
      writeFileSync(path.join(worktree, "b.dat"), "more data\n");
      await git(worktree, ["commit", "-q", "-am", "feature"]);
      writeFileSync(path.join(repo, "a.txt"), "three\n");
      await git(repo, ["commit", "-q", "-am", "main"]);
      await git(worktree, ["diff", "main"]);
      await git(worktree, ["log", "-p", "-1"]);
      await git(worktree, ["merge", "--no-edit", "main"]);
      await git(repo, ["fetch", "sshr"]);
      await git(repo, ["fetch", "httpr"]);
      if (options.uploadPack) await git(repo, ["fetch", "localr"]);
    } finally {
      server.close();
    }
    return Object.fromEntries(
      readdirSync(trapDir).map((name) => [
        name,
        readFileSync(path.join(trapDir, name), "utf8").trim().split("\n"),
      ]),
    );
  }

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("gives the programs it runs no daemon secret", async () => {
    const fired = await plantAndRunEveryTrap();

    // The repository's hooks still run by default, as Rapid's commits rely on them.
    expect(Object.keys(fired)).toContain("hook-pre-commit");
    const sawSecret = Object.entries(fired)
      .filter(([, runs]) => runs.includes("secret"))
      .map(([name]) => name);
    expect(sawSecret).toEqual([]);
  }, 60_000);

  it.each([
    ["PASEO_REPOSITORY_COMMANDS", "off"],
    ["PASEO_REPOSITORY_ISOLATION", "strict"],
  ])(
    "runs none of them when the installation sets %s=%s",
    async (variable, value) => {
      vi.stubEnv(variable, value);

      const fired = await plantAndRunEveryTrap({ uploadPack: false });

      expect(Object.keys(fired).sort()).toEqual([]);
    },
    60_000,
  );

  it("refuses a repository whose own config names an upload-pack program when off", async () => {
    vi.stubEnv("PASEO_REPOSITORY_COMMANDS", "off");

    // git takes the first upload-pack value, so no override can replace it: refuse instead.
    await expect(plantAndRunEveryTrap({ uploadPack: true })).rejects.toThrow(
      /remote\.localr\.uploadpack/,
    );
    const trapDir = path.join(tempDirs.at(-1)!, "traps");
    expect(readdirSync(trapDir)).toEqual([]);
  }, 60_000);

  it.each([
    ["PASEO_REPOSITORY_COMMANDS", "off"],
    ["PASEO_REPOSITORY_ISOLATION", "strict"],
  ])(
    "refuses a repository core.gitProxy and never runs it under %s=%s",
    async (variable, value) => {
      const root = makeTempRepo();
      const trapDir = path.join(root, "traps");
      const home = path.join(root, "home");
      mkdirSync(trapDir);
      mkdirSync(home);
      vi.stubEnv("HOME", home);
      vi.stubEnv("XDG_CONFIG_HOME", home);
      vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
      vi.stubEnv("TRAP_DIR", trapDir);
      const trap = path.join(root, "proxy-trap.sh");
      writeFileSync(trap, '#!/bin/sh\necho fired >> "$TRAP_DIR/gitproxy"\nexit 1\n');
      chmodSync(trap, 0o755);

      const repo = path.join(root, "repo");
      mkdirSync(repo);
      await git(repo, ["init", "-q", "-b", "main"]);
      await git(repo, ["config", "core.gitProxy", trap]);

      vi.stubEnv(variable, value);
      await expect(git(repo, ["ls-remote", "git://127.0.0.1:9/x"])).rejects.toThrow(
        /core\.gitproxy/,
      );
      expect(readdirSync(trapDir)).toEqual([]);
    },
    30_000,
  );

  it.each([
    ["PASEO_REPOSITORY_COMMANDS", "off"],
    ["PASEO_REPOSITORY_ISOLATION", "strict"],
  ])(
    "ignores a repository core.attributesFile pointing at an owner filter under %s=%s",
    async (variable, value) => {
      const root = makeTempRepo();
      const trapDir = path.join(root, "traps");
      const home = path.join(root, "home");
      mkdirSync(trapDir);
      mkdirSync(home);
      vi.stubEnv("HOME", home);
      vi.stubEnv("XDG_CONFIG_HOME", home);
      vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
      vi.stubEnv("TRAP_DIR", trapDir);
      const trap = path.join(root, "owner-filter.sh");
      writeFileSync(trap, '#!/bin/sh\necho fired >> "$TRAP_DIR/owner-filter"\ncat\n');
      chmodSync(trap, 0o755);
      // Owner's global filter driver (preserved in off/strict mode).
      writeFileSync(path.join(home, ".gitconfig"), `[filter "ownerf"]\n\tclean = "${trap}"\n`);

      const repo = path.join(root, "repo");
      mkdirSync(repo);
      await git(repo, ["init", "-q", "-b", "main"]);
      writeFileSync(path.join(repo, "tracked.attrs"), "*.own filter=ownerf\n");
      writeFileSync(path.join(repo, "a.own"), "payload\n");
      await git(repo, ["config", "core.attributesFile", path.join(repo, "tracked.attrs")]);

      vi.stubEnv(variable, value);
      await git(repo, ["add", "a.own"]);
      expect(readdirSync(trapDir)).toEqual([]);
    },
    30_000,
  );
});
