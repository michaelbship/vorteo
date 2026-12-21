import { lstat, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureAntigravityAccountSkills } from "../../../../../../plugins/antigravity-provider/server/accounts.js";
import type { AgentSessionConfig } from "../../agent/agent-sdk-types.js";
import { launchAntigravityHome } from "../../agent/create-agent/create.js";
import { inventorySkills } from "./inventory.js";
import { captureSkillPolicy } from "./policy.js";

const tempDirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function writeSkill(dir: string, name: string, description = `${name} skill`): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${description}\n---\nInstructions for ${name}\n`,
  );
}

describe("Antigravity skills discovery, inventory, linking, and policy parity", () => {
  it("discovers shared ~/.agents, project .agents, built-in .gemini, and account-local skills without duplicating symlinks", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "ag-skills-home-"));
    const accountHome = await mkdtemp(path.join(os.tmpdir(), "ag-skills-acct-"));
    tempDirs.push(home, accountHome);

    const project = path.join(home, "redwood-homes");
    await mkdir(path.join(project, ".git"), { recursive: true });

    await writeSkill(path.join(home, ".agents/skills/paseo"), "paseo");
    await writeFile(
      path.join(home, ".agents/skills/paseo/.paseo-managed-files.json"),
      JSON.stringify({ version: 1, files: { "SKILL.md": "abc" } }),
    );
    await writeSkill(path.join(home, ".agents/skills/framing-guide"), "framing-guide");
    await writeSkill(path.join(project, ".agents/skills/site-checklist"), "site-checklist");
    await writeSkill(
      path.join(accountHome, ".gemini/antigravity-cli/builtin/skills/agy-guide"),
      "agy-guide",
    );
    await writeSkill(path.join(accountHome, ".agents/skills/account-only"), "account-only");
    // Symlink matching the daemon skill should not produce a duplicate entry in inventory.
    await symlink(
      path.join(home, ".agents/skills/paseo"),
      path.join(accountHome, ".agents/skills/paseo"),
    );

    const inventory = await inventorySkills({
      home,
      cwd: project,
      antigravityHome: accountHome,
      provider: "antigravity",
    });

    const names = inventory.skills.map((skill) => skill.name).sort();
    expect(names).toEqual([
      "account-only",
      "agy-guide",
      "framing-guide",
      "paseo",
      "site-checklist",
    ]);

    const paseo = inventory.skills.find((skill) => skill.name === "paseo");
    expect(paseo?.owner).toBe("vorteo");
    expect(paseo?.providers).toEqual(["codex", "antigravity"]);

    const projectSkill = inventory.skills.find((skill) => skill.name === "site-checklist");
    expect(projectSkill?.owner).toBe("project");
    expect(projectSkill?.providers).toEqual(["codex", "antigravity"]);

    const builtin = inventory.skills.find((skill) => skill.name === "agy-guide");
    expect(builtin?.owner).toBe("provider");
    expect(builtin?.providers).toEqual(["antigravity"]);
  });

  it("does not double-list skills when an isolated Antigravity account symlinks .agents directly to realHome/.agents", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "ag-symlink-home-"));
    const accountHome = await mkdtemp(path.join(os.tmpdir(), "ag-symlink-acct-"));
    tempDirs.push(home, accountHome);

    await writeSkill(path.join(home, ".agents/skills/paseo"), "paseo");
    await symlink(path.join(home, ".agents"), path.join(accountHome, ".agents"));

    const inventory = await inventorySkills({
      home,
      antigravityHome: accountHome,
      provider: "antigravity",
    });
    expect(inventory.skills.map((skill) => skill.name)).toEqual(["paseo"]);
  });

  it("ensures plugin-level account skills link cleanly on fresh and existing real .agents folders", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "ag-plugin-home-"));
    const freshAccount = await mkdtemp(path.join(os.tmpdir(), "ag-plugin-fresh-"));
    const realAgentsAccount = await mkdtemp(path.join(os.tmpdir(), "ag-plugin-real-"));
    tempDirs.push(home, freshAccount, realAgentsAccount);

    await writeSkill(path.join(home, ".agents/skills/paseo"), "paseo");
    await mkdir(path.join(realAgentsAccount, ".agents/skills"), { recursive: true });

    await ensureAntigravityAccountSkills(freshAccount, home);
    expect((await lstat(path.join(freshAccount, ".agents"))).isSymbolicLink()).toBe(true);

    await ensureAntigravityAccountSkills(realAgentsAccount, home);
    expect(
      (await lstat(path.join(realAgentsAccount, ".agents/skills/paseo"))).isSymbolicLink(),
    ).toBe(true);
  });

  it("resolves isolated Antigravity HOME overrides and fails closed on restricted skill policies", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "ag-policy-home-"));
    tempDirs.push(home);
    await mkdir(path.join(home, ".git"));

    expect(
      launchAntigravityHome(
        "antigravity",
        {
          providers: {
            "antigravity-account-1": {
              extends: "antigravity",
              env: { HOME: "/tmp/antigravity-fixture/account-1" },
            },
          },
        },
        "antigravity-account-1",
      ),
    ).toBe("/tmp/antigravity-fixture/account-1");

    const unrestricted: AgentSessionConfig = {
      provider: "antigravity",
      cwd: home,
    };
    await expect(
      captureSkillPolicy(unrestricted, "antigravity", { home }),
    ).resolves.toBeUndefined();

    const restricted: AgentSessionConfig = {
      provider: "antigravity",
      cwd: home,
      profileLaunch: {
        profile: {
          id: "shared-profile/antigravity/strict",
          name: "Strict",
          provider: "antigravity",
          skillPolicy: { mode: "none" },
        },
      },
    };
    await expect(captureSkillPolicy(restricted, "antigravity", { home })).rejects.toThrow(
      "no verified session skill filter",
    );
  });
});
