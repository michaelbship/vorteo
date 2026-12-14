import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  gitProcessEnv,
  parseGitConfigList,
  RepositoryGitProgramError,
  repositoryProgramOverrides,
} from "./git-process-env.js";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("gitProcessEnv", () => {
  it("always drops the daemon's secrets and keeps everything else", async () => {
    const env = await gitProcessEnv({
      env: { PASEO_PASSWORD: "fake-daemon-password-aa11", PATH: "/usr/bin", HOME: "/h" },
    });
    expect(env.PASEO_PASSWORD).toBeUndefined();
    expect(env.PATH).toBe("/usr/bin");
    expect(env.GIT_CONFIG_COUNT).toBeUndefined();
  });

  it("keeps the owner's helper and drops the repository's when commands are off", () => {
    const entries = parseGitConfigList(
      [
        "global\0credential.helper\nowner-helper",
        "local\0credential.helper\nrepository-helper",
        "local\0filter.Lfs.smudge\nrepository-filter",
        "local\0user.name\nt",
        "",
      ].join("\0"),
    );
    expect(repositoryProgramOverrides(entries)).toEqual([
      ["credential.helper", ""],
      ["credential.helper", "owner-helper"],
      ["filter.Lfs.smudge", "cat"],
    ]);
  });

  it("refuses an upload-pack program the repository names, since git takes the first value", () => {
    const entries = parseGitConfigList("local\0remote.origin.uploadpack\nx\0");
    expect(() => repositoryProgramOverrides(entries)).toThrow(RepositoryGitProgramError);
  });

  it("refuses a repository core.gitProxy, since git takes the first matching value", () => {
    const entries = parseGitConfigList("local\0core.gitproxy\n/tmp/proxy.sh\0");
    expect(() => repositoryProgramOverrides(entries)).toThrow(RepositoryGitProgramError);
  });

  it("drops a repository core.attributesFile while keeping the owner's global value", () => {
    const repoOnly = parseGitConfigList("local\0core.attributesfile\n./tracked.attrs\0");
    expect(repositoryProgramOverrides(repoOnly)).toEqual([["core.attributesfile", ""]]);

    const withOwner = parseGitConfigList(
      [
        "global\0core.attributesfile\n/home/owner/.gitattributes",
        "local\0core.attributesfile\n./tracked.attrs",
        "",
      ].join("\0"),
    );
    expect(repositoryProgramOverrides(withOwner)).toEqual([
      ["core.attributesfile", ""],
      ["core.attributesfile", "/home/owner/.gitattributes"],
    ]);
  });
});

// Every git the daemon or a helper starts must get the wrapper's environment. A new call that
// spawns git without it fails here, naming its file and line.
describe("git spawns in the daemon's source", () => {
  const roots = ["packages/server/src", "plugins"];
  /** Call sites that start git without the wrapper, each with its reason. */
  const exempt: Record<string, string> = {
    // Plugins cannot import server code; this one runs only `ls-files` and `check-ignore`,
    // which start no program, with fsmonitor and hooks switched off on its command line.
    "plugins/worktree-include/server/copy.ts": "read-only listing with guards on the command line",
    // Runs `git` inside a container through `docker exec`; the container's environment applies.
    "packages/server/src/server/factory/lean/delivery/adapters.ts:docker":
      "git runs inside the delivery container",
    // `run` is service-control's runCommand, which gives git the wrapper's environment itself.
    "packages/server/src/server/execution-installation/release-upgrade-runtime.ts":
      "git goes through runCommand, which applies the wrapper",
  };
  const spawnPattern =
    /\b(spawn|spawnSync|execFile|execFileSync|execFileAsync|execute|exec|run|spawnProcess|execCommand)\(\s*("git"|gitBinary|binary)\s*,/g;
  const wrapperTokens = ["gitProcessEnv", "gitOptions", "environment.env", "env: gitEnv"];

  function sourceFiles(directory: string): string[] {
    const files: string[] = [];
    for (const name of readdirSync(directory)) {
      if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
      const full = path.join(directory, name);
      if (statSync(full).isDirectory()) files.push(...sourceFiles(full));
      else if (/\.(ts|mts|mjs)$/.test(name) && !/\.(test|spec|e2e|fixture)\./.test(name))
        files.push(full);
    }
    return files;
  }

  it("all pass the daemon's git environment", () => {
    const bypassing: string[] = [];
    for (const root of roots) {
      for (const file of sourceFiles(path.join(repositoryRoot, root))) {
        const relative = path.relative(repositoryRoot, file);
        if (relative.includes("/test-utils/") || relative.includes("/test/")) continue;
        const text = readFileSync(file, "utf8");
        for (const match of text.matchAll(spawnPattern)) {
          const line = text.slice(0, match.index).split("\n").length;
          const window = text.slice(match.index).split("\n").slice(0, 26).join("\n");
          const localRunner =
            /^\s*run\(\s*"git"/.test(match[0]) &&
            /async function run\(\s*command: "git"/.test(text);
          if (wrapperTokens.some((token) => window.includes(token)) || localRunner) continue;
          if (exempt[relative] || (window.includes("docker") && exempt[`${relative}:docker`]))
            continue;
          if (match[2] === "binary" && !/git/i.test(window)) continue;
          bypassing.push(`${relative}:${line}`);
        }
      }
    }
    expect(bypassing).toEqual([]);
  });
});
