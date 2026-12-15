import { lstat, mkdir, mkdtemp, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bootstrapIsolatedHome } from "./isolated-home.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("bootstrapIsolatedHome", () => {
  it("creates accountDir and .config as real directories with 0700 mode", async () => {
    const root = await makeTempDir("isolated-home-root-");
    const realHome = path.join(root, "real-home");
    const accountDir = path.join(root, "accounts", "acct-1");
    await mkdir(realHome, { recursive: true });

    const result = await bootstrapIsolatedHome({ accountDir, realHome });

    expect(result.gitConfigGlobal).toBeUndefined();
    const accountStat = await lstat(accountDir);
    const configStat = await lstat(path.join(accountDir, ".config"));
    expect(accountStat.isDirectory()).toBe(true);
    expect(accountStat.isSymbolicLink()).toBe(false);
    expect(configStat.isDirectory()).toBe(true);
    expect(configStat.isSymbolicLink()).toBe(false);

    if (process.platform !== "win32") {
      expect(accountStat.mode & 0o777).toBe(0o700);
      expect(configStat.mode & 0o777).toBe(0o700);
    }
  });

  it("symlinks existing allowlisted entries and skips missing ones idempotently", async () => {
    const root = await makeTempDir("isolated-home-links-");
    const realHome = path.join(root, "real-home");
    const accountDir = path.join(root, "account");
    const nixTarget = path.join(root, "nix-store-profile");

    await mkdir(path.join(realHome, ".agents"), { recursive: true });
    await mkdir(path.join(realHome, ".config", "gh"), { recursive: true });
    await mkdir(nixTarget, { recursive: true });
    await writeFile(path.join(realHome, ".npmrc"), "registry=https://registry.npmjs.org/\n");
    await symlink(nixTarget, path.join(realHome, ".nix-profile"));

    const first = await bootstrapIsolatedHome({ accountDir, realHome });
    expect(first.gitConfigGlobal).toBeUndefined();

    expect((await lstat(path.join(accountDir, ".agents"))).isSymbolicLink()).toBe(true);
    expect(await readlink(path.join(accountDir, ".agents"))).toBe(path.join(realHome, ".agents"));

    expect((await lstat(path.join(accountDir, ".npmrc"))).isSymbolicLink()).toBe(true);
    expect(await readlink(path.join(accountDir, ".npmrc"))).toBe(path.join(realHome, ".npmrc"));

    expect((await lstat(path.join(accountDir, ".nix-profile"))).isSymbolicLink()).toBe(true);
    expect(await readlink(path.join(accountDir, ".nix-profile"))).toBe(
      path.join(realHome, ".nix-profile"),
    );

    expect((await lstat(path.join(accountDir, ".config", "gh"))).isSymbolicLink()).toBe(true);
    expect(await readlink(path.join(accountDir, ".config", "gh"))).toBe(
      path.join(realHome, ".config", "gh"),
    );

    // Missing entries in realHome are not created in accountDir.
    await expect(lstat(path.join(accountDir, ".ssh"))).rejects.toMatchObject({ code: "ENOENT" });

    // Pre-existing directory in accountDir is preserved and repeated calls are idempotent.
    await mkdir(path.join(accountDir, ".local"), { recursive: true });
    await writeFile(path.join(accountDir, ".local", "keep"), "ok");
    await mkdir(path.join(realHome, ".local"), { recursive: true });

    const second = await bootstrapIsolatedHome({ accountDir, realHome });
    expect(second.gitConfigGlobal).toBeUndefined();
    expect((await lstat(path.join(accountDir, ".local"))).isDirectory()).toBe(true);
    expect((await lstat(path.join(accountDir, ".local"))).isSymbolicLink()).toBe(false);
    expect((await stat(path.join(accountDir, ".local", "keep"))).isFile()).toBe(true);
  });

  it("hard-blocks linking credential directories, .config as a whole, and path traversals", async () => {
    const root = await makeTempDir("isolated-home-block-");
    const realHome = path.join(root, "real-home");
    const accountDir = path.join(root, "account");
    const outsideFile = path.join(root, "outside-secret");

    await writeFile(outsideFile, "secret");
    await mkdir(path.join(realHome, ".gemini"), { recursive: true });
    await mkdir(path.join(realHome, ".config", "antigravity"), { recursive: true });
    await mkdir(path.join(realHome, ".claude"), { recursive: true });
    await writeFile(path.join(realHome, ".claude", "creds.json"), "{}");
    await mkdir(path.join(realHome, ".codex"), { recursive: true });
    await mkdir(path.join(realHome, ".paseo"), { recursive: true });
    await mkdir(path.join(realHome, ".agents"), { recursive: true });
    await writeFile(path.join(realHome, ".gitconfig"), "[user]\n\tname = Test\n");

    const result = await bootstrapIsolatedHome({
      accountDir,
      realHome,
      allowlist: [
        ".gemini",
        ".gemini/oauth_creds.json",
        ".config/antigravity",
        ".config/antigravity/state",
        ".claude",
        ".claude/creds.json",
        ".codex",
        ".paseo",
        ".config",
        ".config/",
        "./.claude",
        "a/../.codex",
        ".gitconfig",
        "../outside-secret",
        outsideFile,
        ".",
        "",
        ".agents",
      ],
    });

    expect(result.gitConfigGlobal).toBe(path.join(realHome, ".gitconfig"));

    for (const blocked of [
      ".gemini",
      ".config/antigravity",
      ".claude",
      ".codex",
      ".paseo",
      ".gitconfig",
    ]) {
      await expect(lstat(path.join(accountDir, blocked))).rejects.toMatchObject({ code: "ENOENT" });
    }
    await expect(lstat(path.join(root, "outside-secret"))).resolves.toBeDefined();
    expect((await lstat(path.join(accountDir, ".config"))).isSymbolicLink()).toBe(false);
    expect((await lstat(path.join(accountDir, ".agents"))).isSymbolicLink()).toBe(true);
  });

  it("never symlinks .gitconfig and returns gitConfigGlobal only when present", async () => {
    const root = await makeTempDir("isolated-home-gitconfig-");
    const realHome = path.join(root, "real-home");
    const accountDir = path.join(realHome, ".paseo", "accounts", "acct-2");
    await mkdir(realHome, { recursive: true });
    await writeFile(path.join(realHome, ".gitconfig"), "[user]\n\temail = a@example.com\n");

    const result = await bootstrapIsolatedHome({ accountDir, realHome });

    expect(result.gitConfigGlobal).toBe(path.join(realHome, ".gitconfig"));
    await expect(lstat(path.join(accountDir, ".gitconfig"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("rejects if accountDir/.config already exists as a symlink", async () => {
    const root = await makeTempDir("isolated-home-bad-config-");
    const realHome = path.join(root, "real-home");
    const accountDir = path.join(root, "account");
    await mkdir(path.join(realHome, ".config"), { recursive: true });
    await mkdir(accountDir, { recursive: true });
    await symlink(path.join(realHome, ".config"), path.join(accountDir, ".config"));

    await expect(bootstrapIsolatedHome({ accountDir, realHome })).rejects.toThrow();
  });

  it("refuses to touch realHome when accountDir equals, contains, or overlaps blocked/allowlisted paths, while allowing managed subdirs", async () => {
    const root = await makeTempDir("isolated-home-realhome-guard-");
    const realHome = path.join(root, "real-home");
    const configLinkTarget = path.join(root, "nix-config");
    await mkdir(realHome, { recursive: true });
    await mkdir(configLinkTarget, { recursive: true });
    await symlink(configLinkTarget, path.join(realHome, ".config"));

    await expect(bootstrapIsolatedHome({ accountDir: realHome, realHome })).rejects.toThrow(
      "accountDir must be an isolated directory outside realHome",
    );
    await expect(bootstrapIsolatedHome({ accountDir: root, realHome })).rejects.toThrow(
      "accountDir must be an isolated directory outside realHome",
    );
    await expect(
      bootstrapIsolatedHome({ accountDir: path.join(realHome, ".config"), realHome }),
    ).rejects.toThrow("accountDir must be an isolated directory outside realHome");
    await expect(
      bootstrapIsolatedHome({ accountDir: path.join(realHome, ".cache", "nested"), realHome }),
    ).rejects.toThrow("accountDir must be an isolated directory outside realHome");

    const managedSubdir = path.join(
      realHome,
      ".local",
      "share",
      "vorteo-host",
      "state",
      "host",
      "antigravity-accounts",
      "acct-1",
    );
    await mkdir(managedSubdir, { recursive: true });
    const local = path.join(realHome, ".local");
    const accountLocal = path.join(managedSubdir, ".local");
    await mkdir(path.join(local, "bin"));
    await symlink(local, accountLocal);
    await expect(bootstrapIsolatedHome({ accountDir: managedSubdir, realHome })).resolves.toEqual({
      heavyQueueDir: path.join(realHome, ".local", "share", "vorteo-host", "state", "heavy-jobs"),
    });

    expect((await lstat(accountLocal)).mode & 0o777).toBe(0o700);
    expect(await readlink(path.join(accountLocal, "bin"))).toBe(path.join(local, "bin"));
    await expect(lstat(path.join(accountLocal, "share"))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await lstat(path.join(realHome, ".config"))).isSymbolicLink()).toBe(true);
  });
});
