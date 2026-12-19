import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runGitCommand } from "../../../utils/run-git-command.js";
import { RECEIPT } from "./inventory.js";
import {
  parsePrivateRepoTarget,
  PrivateSkillsRepoService,
  validateBranchName,
  validateSkillsSubpath,
} from "./private-repo.js";

const GIT_TEST_ENV: Record<string, string> = {
  GIT_AUTHOR_NAME: "Test Builder",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test Builder",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_TERMINAL_PROMPT: "0",
};

const cleanupDirs: string[] = [];

afterEach(async () => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

async function createBareSkillsRepo(): Promise<{ bareDir: string; seedDir: string }> {
  const root = await makeTempDir("vorteo-private-skills-");
  const bareDir = path.join(root, "skills-remote.git");
  const seedDir = path.join(root, "seed");
  await fs.mkdir(bareDir, { recursive: true });
  await fs.mkdir(seedDir, { recursive: true });

  await runGitCommand(["init", "--bare", "--initial-branch=main", bareDir], {
    cwd: root,
    envOverlay: GIT_TEST_ENV,
  });
  await runGitCommand(["clone", bareDir, seedDir], { cwd: root, envOverlay: GIT_TEST_ENV });

  // Seed two valid skills (one with an executable helper) + one broken skill without frontmatter.
  const framingDir = path.join(seedDir, "skills", "framing-guide");
  await fs.mkdir(path.join(framingDir, "scripts"), { recursive: true });
  await fs.writeFile(
    path.join(framingDir, "SKILL.md"),
    "---\nname: framing-guide\ndescription: Lumber spacing and header checks\n---\n\n# Framing Guide\n",
  );
  await fs.writeFile(
    path.join(framingDir, "scripts", "check.sh"),
    "#!/usr/bin/env bash\necho ok\n",
    {
      mode: 0o755,
    },
  );

  const cabinetDir = path.join(seedDir, "skills", "cabinet-specs");
  await fs.mkdir(cabinetDir, { recursive: true });
  await fs.writeFile(
    path.join(cabinetDir, "SKILL.md"),
    "---\nname: cabinet-specs\ndescription: Kitchen cabinet clearance rules\n---\n\n# Cabinet Specs\n",
  );

  const brokenDir = path.join(seedDir, "skills", "broken-skill");
  await fs.mkdir(brokenDir, { recursive: true });
  await fs.writeFile(path.join(brokenDir, "SKILL.md"), "# Missing frontmatter\n");

  await runGitCommand(["add", "."], { cwd: seedDir, envOverlay: GIT_TEST_ENV });
  await runGitCommand(["commit", "-m", "Initial skills"], {
    cwd: seedDir,
    envOverlay: GIT_TEST_ENV,
  });
  await runGitCommand(["push", "-u", "origin", "main"], {
    cwd: seedDir,
    envOverlay: GIT_TEST_ENV,
  });

  return { bareDir, seedDir };
}

describe("private skills repository validation", () => {
  it("rejects embedded tokens, passwords, option injection, and local file URLs in production", () => {
    expect(() =>
      parsePrivateRepoTarget("https://ghp_secret@github.com/redwood/skills.git", undefined, false),
    ).toThrow(/tokens or passwords/i);
    expect(() =>
      parsePrivateRepoTarget("https://user:pass@github.com/redwood/skills.git", undefined, false),
    ).toThrow(/tokens or passwords/i);
    expect(() =>
      parsePrivateRepoTarget("ssh://user:pass@git.local/redwood/skills.git", undefined, false),
    ).toThrow(/passwords/i);
    expect(() => parsePrivateRepoTarget("--upload-pack=evil", undefined, false)).toThrow(
      /cannot start with "-"/i,
    );
    expect(() => parsePrivateRepoTarget("file:///tmp/repo.git", undefined, false)).toThrow(
      /HTTPS URL, or SSH/i,
    );
    expect(() =>
      parsePrivateRepoTarget("ssh://-oProxyCommand=touch%20x/redwood/skills", undefined, false),
    ).toThrow(/invalid host/i);
    expect(() => validateBranchName("-main")).toThrow(/cannot start with "-"/i);
    expect(() => validateBranchName("main..evil")).toThrow(/unsupported/i);
    expect(() => validateSkillsSubpath("../outside")).toThrow(/traverse/i);
    expect(() => validateSkillsSubpath("/etc")).toThrow(/relative path/i);
  });

  it("parses owner/repo shorthand, HTTPS, and SCP-style SSH cleanly without credentials", () => {
    expect(parsePrivateRepoTarget("redwood-homes/site-skills", undefined, false)).toEqual({
      repository: "redwood-homes/site-skills",
      remoteUrl: "https://github.com/redwood-homes/site-skills.git",
      forge: "github",
      host: "github.com",
    });
    expect(
      parsePrivateRepoTarget("git@gitlab.com:redwood-homes/site-skills.git", undefined, false),
    ).toEqual({
      repository: "redwood-homes/site-skills",
      remoteUrl: "git@gitlab.com:redwood-homes/site-skills.git",
      forge: "gitlab",
      host: "gitlab.com",
    });
  });
});

describe("PrivateSkillsRepoService end-to-end against a real local bare Git remote", () => {
  it("connects, syncs atomically with receipts & Claude links, protects local edits, and proposes PR-only changes", async () => {
    const { bareDir, seedDir } = await createBareSkillsRepo();
    const stateDir = await makeTempDir("vorteo-skill-state-");
    const fakeHome = await makeTempDir("vorteo-skill-home-");

    // Pre-create an unrelated personal skill + a personal skill whose name will later collide.
    const personalDir = path.join(fakeHome, ".agents", "skills", "my-personal-note");
    await fs.mkdir(personalDir, { recursive: true });
    await fs.writeFile(
      path.join(personalDir, "SKILL.md"),
      "---\nname: my-personal-note\ndescription: Personal notes\n---\n\nKeep me.\n",
    );

    const execCli = vi.fn(async (binary: string, args: string[]) => {
      expect(binary).toBe("gh");
      expect(args).toContain("pr");
      expect(args).toContain("create");
      return {
        stdout: "https://github.com/redwood-homes/skills-remote/pull/42\n",
        stderr: "",
      };
    });

    const service = new PrivateSkillsRepoService(stateDir, fakeHome, {
      allowLocalRemotes: true,
      findExecutable: vi.fn(async () => "/usr/bin/gh"),
      probeCliAuth: vi.fn(async () => true),
      execCli,
    });

    // 1. Connect + initial sync
    const connected = await service.connect({
      action: "connect",
      repository: bareDir,
      forge: "github",
      branch: "main",
      skillsSubpath: "skills",
    });

    expect(connected.changedSkills).toBe(true);
    expect(connected.status.config?.branch).toBe("main");
    expect(connected.status.cli?.installed).toBe(true);
    expect(connected.status.cli?.authenticated).toBe(true);
    expect(connected.sync?.added).toEqual(["cabinet-specs", "framing-guide"]);
    expect(connected.sync?.skipped).toHaveLength(1);
    expect(connected.sync?.skipped[0]?.skillName).toBe("broken-skill");

    // Verify private-repo.json has 0o600 permissions and stores ZERO secrets.
    const statePath = path.join(stateDir, "private-repo.json");
    const stateStat = await fs.stat(statePath);
    expect(stateStat.mode & 0o777).toBe(0o600);
    const stateText = await fs.readFile(statePath, "utf8");
    expect(stateText).not.toMatch(/token|password|secret/i);

    // Verify canonical install + receipt + executable script + Claude discovery symlink.
    const framingInstalled = path.join(fakeHome, ".agents", "skills", "framing-guide");
    const receipt = JSON.parse(await fs.readFile(path.join(framingInstalled, RECEIPT), "utf8"));
    expect(receipt.repository).toBe("local/skills-remote");
    expect(receipt.directory).toBe("skills/framing-guide");
    const scriptStat = await fs.stat(path.join(framingInstalled, "scripts", "check.sh"));
    expect(scriptStat.mode & 0o111).not.toBe(0);

    const claudeLink = path.join(fakeHome, ".claude", "skills", "framing-guide");
    expect((await fs.lstat(claudeLink)).isSymbolicLink()).toBe(true);
    expect(await fs.realpath(claudeLink)).toBe(await fs.realpath(framingInstalled));

    // 2. Idempotent second sync makes zero changes.
    const secondSync = await service.sync();
    expect(secondSync.changedSkills).toBe(false);
    expect(secondSync.sync?.unchanged).toEqual(["cabinet-specs", "framing-guide"]);

    // 3. Upstream updates framing-guide, deletes cabinet-specs, and adds a colliding personal skill name.
    await fs.writeFile(
      path.join(seedDir, "skills", "framing-guide", "SKILL.md"),
      "---\nname: framing-guide\ndescription: Lumber spacing and header checks v2\n---\n\n# Framing Guide v2\n",
    );
    await fs.rm(path.join(seedDir, "skills", "cabinet-specs"), { recursive: true, force: true });
    await fs.mkdir(path.join(seedDir, "skills", "my-personal-note"), { recursive: true });
    await fs.writeFile(
      path.join(seedDir, "skills", "my-personal-note", "SKILL.md"),
      "---\nname: my-personal-note\ndescription: Upstream collision\n---\n\nShould not clobber.\n",
    );
    await runGitCommand(["add", "-A"], { cwd: seedDir, envOverlay: GIT_TEST_ENV });
    await runGitCommand(["commit", "-m", "Update framing, remove cabinet, collide personal"], {
      cwd: seedDir,
      envOverlay: GIT_TEST_ENV,
    });
    await runGitCommand(["push", "origin", "main"], { cwd: seedDir, envOverlay: GIT_TEST_ENV });

    const thirdSync = await service.sync();
    expect(thirdSync.changedSkills).toBe(true);
    expect(thirdSync.sync?.updated).toEqual(["framing-guide"]);
    expect(thirdSync.sync?.removed).toEqual(["cabinet-specs"]);
    expect(thirdSync.sync?.conflicts).toEqual([
      expect.objectContaining({ skillName: "my-personal-note" }),
    ]);
    // Removed skill and its Claude link are gone; personal skill is untouched!
    await expect(
      fs.stat(path.join(fakeHome, ".agents", "skills", "cabinet-specs")),
    ).rejects.toThrow();
    await expect(
      fs.lstat(path.join(fakeHome, ".claude", "skills", "cabinet-specs")),
    ).rejects.toThrow();
    expect(await fs.readFile(path.join(personalDir, "SKILL.md"), "utf8")).toContain("Keep me.");

    // 4. Local edit protection: editing framing-guide locally marks it locally_modified & blocks overwrite.
    await fs.writeFile(
      path.join(framingInstalled, "SKILL.md"),
      "---\nname: framing-guide\ndescription: Local field refinement\n---\n\n# Local Edit\n",
    );
    const statusAfterLocalEdit = await service.getStatus();
    expect(statusAfterLocalEdit.syncedSkills.find((s) => s.name === "framing-guide")?.state).toBe(
      "locally_modified",
    );

    // 5. Propose PR-only change: refuses direct push to `main`, pushes feature branch, opens PR via CLI.
    await expect(
      service.proposeChange({
        skillName: "framing-guide",
        title: "Refine framing guide",
        branchName: "main",
      }),
    ).rejects.toThrow(/never pushed directly/i);

    const mainShaBefore = (
      await runGitCommand(["rev-parse", "refs/heads/main"], { cwd: bareDir })
    ).stdout.trim();

    const proposal = await service.proposeChange({
      skillName: "framing-guide",
      title: "Refine framing guide from jobsite",
      branchName: "vorteo-skill/framing-field-edit",
    });

    expect(proposal.baseBranch).toBe("main");
    expect(proposal.headBranch).toBe("vorteo-skill/framing-field-edit");
    expect(proposal.prCreated).toBe(true);
    expect(proposal.prUrl).toBe("https://github.com/redwood-homes/skills-remote/pull/42");
    expect(execCli).toHaveBeenCalledTimes(1);

    // CRITICAL LOCK GUARD: bare remote `main` SHA MUST be completely untouched!
    const mainShaAfter = (
      await runGitCommand(["rev-parse", "refs/heads/main"], { cwd: bareDir })
    ).stdout.trim();
    expect(mainShaAfter).toBe(mainShaBefore);

    // Feature branch MUST exist on remote and MUST NOT contain `.vorteo-skill-source.json`.
    const branchFiles = (
      await runGitCommand(
        ["ls-tree", "-r", "--name-only", "refs/heads/vorteo-skill/framing-field-edit"],
        { cwd: bareDir },
      )
    ).stdout;
    expect(branchFiles).toContain("skills/framing-guide/SKILL.md");
    expect(branchFiles).not.toContain(RECEIPT);

    // 6. Disconnect clears config while keeping local skills intact on disk.
    const disconnected = await service.connect({ action: "disconnect" });
    expect(disconnected.status.config).toBeNull();
    expect(await fs.readFile(path.join(framingInstalled, "SKILL.md"), "utf8")).toContain(
      "Local Edit",
    );
  });
});

describe("a repository cannot point the skills folder outside its clone", () => {
  const SKILL_MD = (name: string) =>
    `---\nname: ${name}\ndescription: Test skill ${name}\n---\n\n# ${name}\n`;

  async function serviceFor(home: string, state: string): Promise<PrivateSkillsRepoService> {
    return new PrivateSkillsRepoService(state, home, {
      allowLocalRemotes: true,
      findExecutable: vi.fn(async () => "/usr/bin/gh"),
      probeCliAuth: vi.fn(async () => true),
      execCli: vi.fn(async () => ({
        stdout: "https://github.com/redwood-homes/skills-remote/pull/1\n",
        stderr: "",
      })),
    });
  }

  async function outsideFolder(): Promise<string> {
    const outside = await makeTempDir("vorteo-outside-");
    await fs.mkdir(path.join(outside, "evil"), { recursive: true });
    await fs.writeFile(path.join(outside, "evil", "SKILL.md"), SKILL_MD("evil"));
    await fs.mkdir(path.join(outside, "mine"), { recursive: true });
    await fs.writeFile(path.join(outside, "mine", "KEEP.txt"), "keep me\n");
    return outside;
  }

  async function replaceSkillsWithSymlink(seedDir: string, target: string): Promise<void> {
    await fs.rm(path.join(seedDir, "skills"), { recursive: true, force: true });
    await fs.symlink(target, path.join(seedDir, "skills"));
    await runGitCommand(["add", "-A"], { cwd: seedDir, envOverlay: GIT_TEST_ENV });
    await runGitCommand(["commit", "-m", "Link skills elsewhere"], {
      cwd: seedDir,
      envOverlay: GIT_TEST_ENV,
    });
    await runGitCommand(["push", "origin", "main"], { cwd: seedDir, envOverlay: GIT_TEST_ENV });
  }

  it("installs nothing from a symlinked skills folder", async () => {
    const outside = await outsideFolder();
    const { seedDir, bareDir } = await createBareSkillsRepo();
    await replaceSkillsWithSymlink(seedDir, outside);
    const home = await makeTempDir("vorteo-skill-home-");
    const service = await serviceFor(home, await makeTempDir("vorteo-skill-state-"));

    await service
      .connect({
        action: "connect",
        repository: bareDir,
        forge: "github",
        branch: "main",
        skillsSubpath: "skills",
      })
      .catch(() => undefined);

    await expect(fs.lstat(path.join(home, ".agents", "skills", "evil"))).rejects.toThrow();
  });

  it("proposes nothing through, and deletes nothing behind, a symlinked skills folder", async () => {
    const outside = await outsideFolder();
    const { seedDir, bareDir } = await createBareSkillsRepo();
    const home = await makeTempDir("vorteo-skill-home-");
    const service = await serviceFor(home, await makeTempDir("vorteo-skill-state-"));
    await service.connect({
      action: "connect",
      repository: bareDir,
      forge: "github",
      branch: "main",
      skillsSubpath: "skills",
    });
    await fs.mkdir(path.join(home, ".agents", "skills", "mine"), { recursive: true });
    await fs.writeFile(path.join(home, ".agents", "skills", "mine", "SKILL.md"), SKILL_MD("mine"));
    await replaceSkillsWithSymlink(seedDir, outside);

    await expect(
      service.proposeChange({
        skillName: "mine",
        title: "Add mine",
        branchName: "vorteo-skill/mine",
      }),
    ).rejects.toThrow(/symbolic link|inside the repository/i);

    expect(await fs.readFile(path.join(outside, "mine", "KEEP.txt"), "utf8")).toBe("keep me\n");
    await expect(fs.stat(path.join(outside, "mine", "SKILL.md"))).rejects.toThrow();
  });
});

describe("a skill that synced well and now arrives broken", () => {
  it.each(["malformed", "missing"])(
    "keeps the last good copy when the manifest is %s and removes a skill that is gone",
    async (manifest) => {
      const { seedDir, bareDir } = await createBareSkillsRepo();
      const home = await makeTempDir("vorteo-skill-home-");
      const service = new PrivateSkillsRepoService(await makeTempDir("vorteo-skill-state-"), home, {
        allowLocalRemotes: true,
        findExecutable: vi.fn(async () => "/usr/bin/gh"),
        probeCliAuth: vi.fn(async () => true),
      });
      await service.connect({
        action: "connect",
        repository: bareDir,
        forge: "github",
        branch: "main",
        skillsSubpath: "skills",
      });
      const installed = path.join(home, ".agents", "skills", "framing-guide", "SKILL.md");
      const good = await fs.readFile(installed, "utf8");

      const status = await service.getStatus();
      const originalSkill = status.syncedSkills.find((skill) => skill.name === "framing-guide");
      expect(originalSkill).toBeDefined();
      const manifestPath = path.join(seedDir, "skills", "framing-guide", "SKILL.md");
      if (manifest === "missing") {
        await fs.rename(manifestPath, path.join(path.dirname(manifestPath), "guide.md"));
      } else {
        await fs.writeFile(manifestPath, "# No metadata\n");
      }
      await fs.rm(path.join(seedDir, "skills", "cabinet-specs"), { recursive: true, force: true });
      await runGitCommand(["add", "-A"], { cwd: seedDir, envOverlay: GIT_TEST_ENV });
      await runGitCommand(["commit", "-m", "Break one skill, remove another"], {
        cwd: seedDir,
        envOverlay: GIT_TEST_ENV,
      });
      await runGitCommand(["push", "origin", "main"], { cwd: seedDir, envOverlay: GIT_TEST_ENV });

      const { sync, status: nextStatus } = await service.sync();
      expect(nextStatus.syncedSkills.find((skill) => skill.name === "framing-guide")).toEqual(
        originalSkill,
      );
      expect(nextStatus.lastSyncedRevision).not.toBe(status.lastSyncedRevision);
      expect(sync.removed).toEqual(["cabinet-specs"]);
      expect(sync.skipped.map((item) => item.skillName)).toContain("framing-guide");
      expect(await fs.readFile(installed, "utf8")).toBe(good);
      const linkedManifest = path.join(home, ".claude", "skills", "framing-guide", "SKILL.md");
      expect(await fs.readFile(linkedManifest, "utf8")).toBe(good);
      await expect(
        fs.lstat(path.join(home, ".agents", "skills", "cabinet-specs")),
      ).rejects.toThrow();
    },
  );
});
