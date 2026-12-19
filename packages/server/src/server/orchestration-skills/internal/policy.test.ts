import {
  chmod,
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  cp,
  symlink,
  realpath,
  rename,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  captureSkillPolicy,
  replaceSessionSkillSnapshot,
  sessionSkillSnapshot,
  verifySkillSnapshot,
} from "./policy";
import { refreshSkillSnapshot } from "./refresh";
import { codexSkillFilter } from "./codex-policy";
import { inventorySkills } from "./inventory";
import type { AgentSessionConfig } from "../../agent/agent-sdk-types";

const directories: string[] = [];
// Resume checks read the default home folder; give each test an empty one so the
// developer's own skills, plugins and commands never affect the result.
beforeEach(async () => {
  const userHome = await mkdtemp(path.join(os.tmpdir(), "skill-policy-user-"));
  directories.push(userHome);
  vi.spyOn(os, "homedir").mockReturnValue(userHome);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
async function setup() {
  const home = await mkdtemp(path.join(os.tmpdir(), "skill-policy-"));
  directories.push(home);
  // Stops the project folder walk here instead of at the filesystem root.
  await mkdir(path.join(home, ".git"));
  const directory = path.join(home, ".claude/skills/example");
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, "SKILL.md"),
    "---\nname: example\ndescription: test\n---\nTest",
  );
  const skill = (await inventorySkills({ home })).skills[0];
  const config: AgentSessionConfig = {
    provider: "claude",
    cwd: home,
    profileLaunch: {
      profile: {
        id: "review",
        name: "Review",
        provider: "claude",
        skillPolicy: { mode: "selected", skills: [skill.identity] },
      },
    },
  };
  return { home, directory, skill, config };
}
it("freezes selections independently and refuses changed package contents", async () => {
  const { home, directory, config } = await setup();
  await captureSkillPolicy(config, "claude", { home });
  expect(await verifySkillSnapshot(config)).toEqual(["example"]);
  const second = structuredClone(config);
  second.profileLaunch!.profile.skillPolicy = { mode: "none" };
  await captureSkillPolicy(second, "claude", { home });
  expect(await verifySkillSnapshot(second)).toEqual([]);
  expect(await verifySkillSnapshot(config)).toEqual(["example"]);
  await writeFile(path.join(directory, "script.sh"), "Changed code");
  await expect(verifySkillSnapshot(config)).rejects.toThrow("changed after launch");
});
it("refuses unsupported providers and missing selected identities", async () => {
  const { home, config } = await setup();
  await expect(captureSkillPolicy(config, "unknown", { home })).rejects.toThrow("no verified");
  config.profileLaunch!.profile.skillPolicy = { mode: "selected", skills: ["unavailable"] };
  await expect(captureSkillPolicy(config, "claude", { home })).rejects.toThrow("unavailable");
});
it("excludes equivalent packages without relying on display names", async () => {
  const { home, config, skill } = await setup();
  config.profileLaunch!.profile.skillPolicy = {
    mode: "inherit",
    include: [],
    exclude: [skill.identity],
  };
  await captureSkillPolicy(config, "claude", { home });
  expect(await verifySkillSnapshot(config)).toEqual([]);
});
it("maps native Codex paths to an explicit session allowlist", async () => {
  const selectedDirectory = path.resolve("selected");
  const selectedPath = path.join(selectedDirectory, "SKILL.md");
  const otherPath = path.resolve("other", "SKILL.md");
  const snapshot = {
    capturedAt: "now",
    provider: "codex",
    skills: [{ identity: "one", name: "same-name", path: selectedDirectory, sha256: "hash" }],
  };
  expect(
    (
      await codexSkillFilter(snapshot, [
        { name: "same-name", path: selectedPath },
        { name: "same-name", path: otherPath },
      ])
    ).filter,
  ).toEqual([
    { path: selectedPath, enabled: true },
    { path: otherPath, enabled: false },
  ]);
  await expect(codexSkillFilter(snapshot, [])).rejects.toThrow("did not discover");
});
it("accepts an identical provider skill copy from an account's own Codex home", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "codex-account-skills-"));
  directories.push(home);
  const hostCopy = path.join(home, ".codex/skills/.system/imagegen");
  const accountCopy = path.join(home, "codex-accounts/one/skills/.system/imagegen");
  const changedCopy = path.join(home, "codex-accounts/two/skills/.system/imagegen");
  await mkdir(hostCopy, { recursive: true });
  await writeFile(path.join(hostCopy, "SKILL.md"), "---\nname: imagegen\ndescription: x\n---\n");
  await cp(hostCopy, accountCopy, { recursive: true });
  await cp(hostCopy, changedCopy, { recursive: true });
  await writeFile(path.join(changedCopy, "extra.md"), "Different content");
  const skill = (await inventorySkills({ home })).skills.find((item) => item.name === "imagegen")!;
  const snapshot = {
    capturedAt: "now",
    provider: "codex",
    skills: [{ identity: skill.identity, name: "imagegen", path: hostCopy, sha256: skill.sha256! }],
  };
  const accountPath = path.join(accountCopy, "SKILL.md");
  const changedPath = path.join(changedCopy, "SKILL.md");
  expect(
    (
      await codexSkillFilter(snapshot, [
        { name: "imagegen", path: accountPath },
        { name: "openai-docs", path: path.join(home, "other/SKILL.md") },
      ])
    ).filter,
  ).toEqual([
    { path: accountPath, enabled: true },
    { path: path.join(home, "other/SKILL.md"), enabled: false },
  ]);
  await expect(
    codexSkillFilter(snapshot, [{ name: "imagegen", path: changedPath }]),
  ).rejects.toThrow("did not discover");
});

it("freezes a Codex account's own skill copy so a rewritten ~/.codex cannot break it", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "codex-account-home-"));
  directories.push(home);
  const project = path.join(home, "project");
  await mkdir(path.join(project, ".git"), { recursive: true });
  const hostCopy = path.join(home, ".codex/skills/.system/openai-docs");
  const codexHome = path.join(home, "codex-accounts/one");
  const accountCopy = path.join(codexHome, "skills/.system/openai-docs");
  await mkdir(accountCopy, { recursive: true });
  await writeFile(
    path.join(accountCopy, "SKILL.md"),
    "---\nname: openai-docs\ndescription: x\n---\n",
  );
  // Another Codex build extracted a different version into the shared home.
  await cp(accountCopy, hostCopy, { recursive: true });
  await writeFile(path.join(hostCopy, "extra.md"), "Newer build");
  const skill = (await inventorySkills({ home, codexHome, cwd: project })).skills.find(
    (item) => item.name === "openai-docs",
  )!;
  const config: AgentSessionConfig = {
    provider: "codex-account-one",
    cwd: project,
    profileLaunch: {
      profile: {
        id: "docs",
        name: "Docs",
        provider: "codex",
        skillPolicy: { mode: "selected", skills: [skill.identity] },
      },
    },
  };
  await captureSkillPolicy(config, "codex", { home, codexHome });
  const snapshot = config.profileLaunch!.skillSnapshot!;
  expect(snapshot.skills.map((item) => item.path)).toEqual([await realpath(accountCopy)]);
  const accountPath = path.join(await realpath(accountCopy), "SKILL.md");
  expect(
    (await codexSkillFilter(snapshot, [{ name: "openai-docs", path: accountPath }])).filter,
  ).toEqual([{ path: accountPath, enabled: true }]);
  await writeFile(path.join(hostCopy, "extra.md"), "Rewritten again");
  expect(await verifySkillSnapshot(config)).toEqual(["openai-docs"]);
});

it("does not enable installed packages that the provider disabled by default", async () => {
  const { home, config, skill } = await setup();
  config.profileLaunch!.profile.skillPolicy = {
    mode: "inherit",
    include: [],
    exclude: ["another-identity"],
  };
  await captureSkillPolicy(config, "claude", { home, nativeDefaults: [] });
  expect(await verifySkillSnapshot(config)).toEqual([]);
  config.profileLaunch!.profile.skillPolicy = {
    mode: "inherit",
    include: [skill.identity],
    exclude: [],
  };
  await captureSkillPolicy(config, "claude", { home, nativeDefaults: [] });
  expect(await verifySkillSnapshot(config)).toEqual(["example"]);
});

it("excludes identical copies even when only one has source provenance", async () => {
  const { home, directory, config } = await setup();
  const duplicate = path.join(home, ".claude/skills/duplicate");
  await cp(directory, duplicate, { recursive: true });
  await writeFile(
    path.join(directory, ".vorteo-skill-source.json"),
    JSON.stringify({
      repository: "example/skills",
      revision: "a".repeat(40),
      directory: "skills/example",
    }),
  );
  const installed = (await inventorySkills({ home })).skills.find(
    (skill) => skill.path === directory,
  )!;
  config.profileLaunch!.profile.skillPolicy = {
    mode: "inherit",
    include: [],
    exclude: [installed.identity],
  };
  await captureSkillPolicy(config, "claude", { home, nativeDefaults: ["example"] });
  expect(await verifySkillSnapshot(config)).toEqual([]);
});

it("applies installation exclusions without a profile and keeps an older task's frozen selection", async () => {
  const { home, skill, config } = await setup();
  delete config.profileLaunch;
  const definition = {
    name: "example",
    identity: skill.identity,
    sha256: skill.sha256!,
    source: null,
  };
  await captureSkillPolicy(config, "claude", {
    home,
    nativeDefaults: ["example"],
    installation: { definitions: [definition], excludedIdentities: [] },
  });
  expect(config.skillSnapshot).toBeUndefined();
  const restricted = structuredClone(config);
  await captureSkillPolicy(restricted, "claude", {
    home,
    nativeDefaults: ["example"],
    installation: { definitions: [definition], excludedIdentities: [skill.identity] },
  });
  expect(restricted.profileLaunch).toBeUndefined();
  expect(await verifySkillSnapshot(restricted)).toEqual([]);
  await captureSkillPolicy(config, "claude", {
    home,
    nativeDefaults: ["example"],
    installation: { definitions: [definition], excludedIdentities: [] },
  });
  expect(await verifySkillSnapshot(restricted)).toEqual([]);
  const selected = structuredClone(config);
  selected.profileLaunch = {
    profile: {
      id: "selected",
      name: "Selected",
      provider: "claude",
      skillPolicy: { mode: "selected", skills: [skill.identity] },
    },
  };
  await expect(
    captureSkillPolicy(selected, "claude", {
      home,
      installation: { definitions: [definition], excludedIdentities: [skill.identity] },
    }),
  ).rejects.toThrow("unavailable");
});

it("does not admit unshared personal packages and refuses missing canonical contents", async () => {
  const { home, skill, config } = await setup();
  delete config.profileLaunch;
  await captureSkillPolicy(config, "claude", {
    home,
    nativeDefaults: ["example"],
    installation: { definitions: [], excludedIdentities: [] },
  });
  expect(await verifySkillSnapshot(config)).toEqual([]);
  await expect(
    captureSkillPolicy(config, "claude", {
      home,
      installation: {
        definitions: [
          { name: "example", identity: skill.identity, sha256: "0".repeat(64), source: null },
        ],
        excludedIdentities: [],
      },
    }),
  ).rejects.toThrow("verified shared content");
  await expect(
    captureSkillPolicy(config, "unknown", {
      home,
      installation: { definitions: [], excludedIdentities: [skill.identity] },
    }),
  ).rejects.toThrow("no verified");
});

it("launches restricted sessions when the provider lists defaults without packages", async () => {
  const { home, skill, config } = await setup();
  delete config.profileLaunch;
  const definition = {
    name: "example",
    identity: skill.identity,
    sha256: skill.sha256!,
    source: null,
  };
  const personal = path.join(home, ".claude/skills/unshared");
  await mkdir(personal, { recursive: true });
  await writeFile(path.join(personal, "SKILL.md"), "---\nname: unshared\ndescription: t\n---\nT");
  await captureSkillPolicy(config, "claude", {
    home,
    nativeDefaults: ["example", "unshared", "claude-api", "simplify", "synced", "tools:lint"],
    // Only skills Claude labels as bundled are kept; a name an observed package uses, such as
    // the unshared personal skill, and plugin-qualified names never are.
    providerBuiltins: async () => ["claude-api", "simplify", "unshared", "tools:lint"],
    installation: { definitions: [definition], excludedIdentities: [] },
  });
  expect(await verifySkillSnapshot(config)).toEqual(["example", "claude-api", "simplify"]);
  const shadow = path.join(home, ".claude/skills/simplify");
  await mkdir(shadow, { recursive: true });
  await writeFile(path.join(shadow, "SKILL.md"), "---\nname: simplify\ndescription: t\n---\nT");
  expect(await verifySkillSnapshot(config)).toEqual(["example", "claude-api"]);
});

async function bundledSetup() {
  const { home, skill, config } = await setup();
  delete config.profileLaunch;
  const definition = {
    name: "example",
    identity: skill.identity,
    sha256: skill.sha256!,
    source: null,
  };
  await captureSkillPolicy(config, "claude", {
    home,
    nativeDefaults: ["example", "claude-api", "simplify"],
    providerBuiltins: async () => ["claude-api", "simplify"],
    installation: { definitions: [definition], excludedIdentities: ["another-identity"] },
  });
  return { home, config, account: path.join(home, "account") };
}
async function writeSkill(directory: string, name: string) {
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "SKILL.md"), `---\nname: ${name}\ndescription: t\n---\nT`);
}

it("turns off a built-in name claimed later by a plugin in the account's config folder", async () => {
  const { config, account } = await bundledSetup();
  expect(await verifySkillSnapshot(config, { claudeConfigDir: account })).toEqual([
    "example",
    "claude-api",
    "simplify",
  ]);
  // Claude's allowlist would match the plugin skill "tools:simplify" by its suffix.
  await writeSkill(path.join(account, "plugins/cache/market/tools/1.0.0/skills/s"), "simplify");
  expect(await verifySkillSnapshot(config, { claudeConfigDir: account })).toEqual([
    "example",
    "claude-api",
  ]);
  // Marketplace plugins load in place without a cache copy.
  await writeSkill(
    path.join(account, "plugins/marketplaces/official/plugins/api/skills/a"),
    "claude-api",
  );
  expect(await verifySkillSnapshot(config, { claudeConfigDir: account })).toEqual(["example"]);
});

it("does not refuse a resume because the account folder has a same-named copy of a package", async () => {
  const { config, account } = await bundledSetup();
  // Synced account skills often share a name with a shared package; only built-in names
  // are checked against the account folder.
  await writeSkill(path.join(account, "skills/synced/example"), "example");
  expect(await verifySkillSnapshot(config, { claudeConfigDir: account })).toEqual([
    "example",
    "claude-api",
    "simplify",
  ]);
});

it("turns off a built-in name claimed later by frontmatter in the account's skill folder", async () => {
  const { config, account } = await bundledSetup();
  await writeSkill(path.join(account, "skills/api-helper"), "claude-api");
  expect(await verifySkillSnapshot(config, { claudeConfigDir: account })).toEqual([
    "example",
    "simplify",
  ]);
});

it("reads the claimed name of a skill the inventory could not fully inspect", async () => {
  const { config, account } = await bundledSetup();
  // A symlinked file stops the package read, so inventory records only the folder name.
  const linked = path.join(account, "skills/helper");
  await writeSkill(linked, "simplify");
  await symlink(path.join(linked, "SKILL.md"), path.join(linked, "linked.md"));
  // More files than a package may hold has the same effect.
  const large = path.join(account, "skills/large");
  await writeSkill(large, "claude-api");
  for (let index = 0; index < 257; index++)
    await writeFile(path.join(large, `file-${index}.txt`), "x");
  expect(await verifySkillSnapshot(config, { claudeConfigDir: account })).toEqual(["example"]);
});

// chmod cannot make a path unreadable on Windows, so the fail-closed path never runs there.
it.skipIf(process.platform === "win32")(
  "keeps no built-ins when a skill's frontmatter cannot be read",
  async () => {
    const { config, account } = await bundledSetup();
    const unreadable = path.join(account, "skills/locked");
    await writeSkill(unreadable, "other");
    await chmod(path.join(unreadable, "SKILL.md"), 0o000);
    try {
      expect(await verifySkillSnapshot(config, { claudeConfigDir: account })).toEqual(["example"]);
    } finally {
      await chmod(path.join(unreadable, "SKILL.md"), 0o644);
    }
  },
);

it("turns off built-in names claimed in the account's synced skill layout", async () => {
  const { config, account } = await bundledSetup();
  await writeSkill(path.join(account, "skills/synced/helper"), "simplify");
  expect(await verifySkillSnapshot(config, { claudeConfigDir: account })).toEqual([
    "example",
    "claude-api",
  ]);
});

// chmod cannot make a path unreadable on Windows, so the fail-closed path never runs there.
it.skipIf(process.platform === "win32")(
  "keeps no built-ins when a folder inside a plugin root cannot be read",
  async () => {
    const { config, account } = await bundledSetup();
    const locked = path.join(account, "plugins/marketplaces/market/plugins/locked");
    await mkdir(locked, { recursive: true });
    await chmod(locked, 0o000);
    try {
      expect(await verifySkillSnapshot(config, { claudeConfigDir: account })).toEqual(["example"]);
    } finally {
      await chmod(locked, 0o755);
    }
  },
);

it("turns off built-in names claimed by custom commands added after launch", async () => {
  const { home, config, account } = await bundledSetup();
  // Claude lists custom commands as skills and its allowlist matches them by name.
  await mkdir(path.join(home, ".claude/commands"), { recursive: true });
  await writeFile(path.join(home, ".claude/commands/simplify.md"), "Simplify");
  expect(await verifySkillSnapshot(config, { claudeConfigDir: account })).toEqual([
    "example",
    "claude-api",
  ]);
  // A nested plugin command is listed as "group:claude-api" and matches by suffix.
  const commands = path.join(account, "plugins/marketplaces/market/plugins/tools/commands/group");
  await mkdir(commands, { recursive: true });
  await writeFile(path.join(commands, "claude-api.md"), "Call the API");
  expect(await verifySkillSnapshot(config, { claudeConfigDir: account })).toEqual(["example"]);
});

it("turns off built-in names claimed by commands in the user's home folder", async () => {
  const { config } = await bundledSetup();
  const userHome = os.homedir();
  expect(path.basename(userHome)).toMatch(/^skill-policy-user-/);
  await mkdir(path.join(userHome, ".claude/commands"), { recursive: true });
  await writeFile(path.join(userHome, ".claude/commands/claude-api.md"), "Call the API");
  expect(await verifySkillSnapshot(config)).toEqual(["example", "simplify"]);
});

// chmod cannot make a path unreadable on Windows, so the fail-closed path never runs there.
it.skipIf(process.platform === "win32")(
  "keeps no built-ins when only a commands folder cannot be read",
  async () => {
    const { home, config } = await bundledSetup();
    const commands = path.join(home, ".claude/commands");
    await mkdir(commands, { recursive: true });
    await chmod(commands, 0o000);
    try {
      expect(await verifySkillSnapshot(config)).toEqual(["example"]);
    } finally {
      await chmod(commands, 0o755);
    }
  },
);

it("keeps no built-ins when commands are nested deeper than the check reads", async () => {
  const { home, config } = await bundledSetup();
  const deep = path.join(home, ".claude/commands/a/b/c/d");
  await mkdir(deep, { recursive: true });
  await writeFile(path.join(deep, "simplify.md"), "Simplify");
  expect(await verifySkillSnapshot(config)).toEqual(["example"]);
});

it("ignores dependency folders and file symlinks inside plugin roots", async () => {
  const { config, account } = await bundledSetup();
  const plugin = path.join(account, "plugins/cache/market/tools/1.0.0");
  const dependency = path.join(plugin, "node_modules/helper/commands");
  await mkdir(dependency, { recursive: true });
  await writeFile(path.join(dependency, "simplify.md"), "Not a Claude command");
  await mkdir(path.join(plugin, "bin"), { recursive: true });
  await writeFile(path.join(plugin, "bin/tool.js"), "");
  await symlink(path.join(plugin, "bin/tool.js"), path.join(plugin, "tool"));
  await symlink(path.join(plugin, "removed"), path.join(plugin, "dangling"));
  expect(await verifySkillSnapshot(config, { claudeConfigDir: account })).toEqual([
    "example",
    "claude-api",
    "simplify",
  ]);
});

it("reads commands inside a commands folder named like a dependency folder", async () => {
  const { home, config } = await bundledSetup();
  // Claude lists this as "node_modules:simplify", which the allowlist matches by suffix.
  const nested = path.join(home, ".claude/commands/node_modules");
  await mkdir(nested, { recursive: true });
  await writeFile(path.join(nested, "simplify.md"), "Simplify");
  expect(await verifySkillSnapshot(config)).toEqual(["example", "claude-api"]);
});

it("keeps no built-ins when an account skill folder cannot be read", async () => {
  const { config, account } = await bundledSetup();
  await mkdir(account, { recursive: true });
  // A file where the skills folder belongs fails to read with ENOTDIR.
  await writeFile(path.join(account, "skills"), "not a directory");
  expect(await verifySkillSnapshot(config, { claudeConfigDir: account })).toEqual(["example"]);
});

it("resumes a snapshot recorded before built-ins existed with packaged skills only", async () => {
  const { config } = await bundledSetup();
  delete config.skillSnapshot!.builtins;
  expect(await verifySkillSnapshot(config)).toEqual(["example"]);
});

it("leaves built-ins out of selected-only profiles", async () => {
  const { home, skill, config } = await setup();
  await captureSkillPolicy(config, "claude", {
    home,
    providerBuiltins: async () => ["claude-api"],
  });
  expect(config.profileLaunch?.skillSnapshot?.builtins).toBeUndefined();
  expect(await verifySkillSnapshot(config)).toEqual([skill.name]);
});

it("treats a package's folder name as a claim on a built-in name", async () => {
  const { home, skill, config } = await setup();
  delete config.profileLaunch;
  const definition = {
    name: "example",
    identity: skill.identity,
    sha256: skill.sha256!,
    source: null,
  };
  const renamed = path.join(home, ".claude/skills/dataviz");
  await mkdir(renamed, { recursive: true });
  await writeFile(path.join(renamed, "SKILL.md"), "---\nname: charts\ndescription: t\n---\nT");
  await captureSkillPolicy(config, "claude", {
    home,
    nativeDefaults: ["example", "charts", "dataviz"],
    providerBuiltins: async () => ["dataviz"],
    installation: { definitions: [definition], excludedIdentities: [] },
  });
  expect(await verifySkillSnapshot(config)).toEqual(["example"]);
});

it("keeps a moved inherited thread working and never widens its selection", async () => {
  const { home, skill, config } = await setup();
  delete config.profileLaunch;
  await writeSkill(path.join(home, ".claude", "skills", "missing-skill"), "missing-skill");
  config.skillSnapshot = {
    capturedAt: "2026-01-01T00:00:00.000Z",
    provider: "claude",
    skills: [
      {
        identity: skill.identity,
        name: "example",
        path: path.join(home, "previous-host", "example"),
        sha256: skill.sha256!,
      },
      {
        identity: "missing-skill",
        name: "missing-skill",
        path: path.join(home, "previous-host", "other"),
        sha256: "0".repeat(64),
      },
    ],
  };
  const warn = vi.fn();
  // The same content installed here is used from here; the missing skill is dropped, never replaced.
  expect(await verifySkillSnapshot(config, { logger: { warn } })).toEqual(["example"]);
  expect(sessionSkillSnapshot(config)?.skills).toEqual([
    expect.objectContaining({ name: "example", path: skill.resolvedPath ?? skill.path }),
  ]);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(await verifySkillSnapshot(config, { logger: { warn } })).toEqual(["example"]);
  expect(warn).toHaveBeenCalledTimes(1);
});

it("refuses to drop a moved skill when an inventory root cannot be read", async () => {
  const { home, config } = await setup();
  await captureSkillPolicy(config, "claude", { home });
  const snapshot = config.profileLaunch!.skillSnapshot!;
  snapshot.skills[0].path = path.join(home, "previous-host", "example");
  config.skillSnapshot = snapshot;
  delete config.profileLaunch;
  const skillsDir = path.join(home, ".claude", "skills");
  const parked = path.join(home, "offline-skills");
  const account = path.join(home, "account");
  await mkdir(account);
  await writeFile(path.join(account, "skills"), "A file where a skill folder should be");
  await rename(skillsDir, parked);

  await expect(verifySkillSnapshot(config, { claudeConfigDir: account })).rejects.toMatchObject({
    code: "incomplete_inventory",
  });
  expect(sessionSkillSnapshot(config)).toBe(snapshot);

  await rename(path.join(account, "skills"), path.join(account, "broken-root"));
  await mkdir(path.join(account, "skills", "example", "SKILL.md"), { recursive: true });
  await expect(verifySkillSnapshot(config, { claudeConfigDir: account })).rejects.toMatchObject({
    code: "incomplete_inventory",
  });
  await rename(path.join(account, "skills"), path.join(account, "broken-package"));
  await rename(path.join(account, "broken-root"), path.join(account, "skills"));

  await rename(parked, skillsDir);
  await expect(verifySkillSnapshot(config, { claudeConfigDir: account })).rejects.toMatchObject({
    code: "incomplete_inventory",
  });
  await mkdir(path.join(home, ".agents"));
  await writeFile(path.join(home, ".agents", "skills"), "Broken Codex-only root");
  await expect(verifySkillSnapshot(config)).resolves.toEqual(["example"]);
  await expect(verifySkillSnapshot(config, { claudeConfigDir: account })).rejects.toMatchObject({
    code: "incomplete_inventory",
  });
});

it("retries a dropped Claude skill when the thread is reopened", async () => {
  const { home, config, directory } = await setup();
  await captureSkillPolicy(config, "claude", { home });
  config.skillSnapshot = config.profileLaunch!.skillSnapshot!;
  delete config.profileLaunch;
  config.skillSnapshot.skills[0].path = path.join(home, "previous-host", "example");
  const parked = path.join(home, "offline-example");
  await rename(directory, parked);

  const logger = { warn: vi.fn() };
  await expect(verifySkillSnapshot(config, { logger })).resolves.toEqual([]);
  const active = sessionSkillSnapshot(config);
  await rename(parked, directory);
  await expect(verifySkillSnapshot(config, { logger })).resolves.toEqual([]);
  expect(sessionSkillSnapshot(config)).toBe(active);
  expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
    { skills: ["example"], provider: "claude" },
    expect.any(String),
  );

  const reopened: AgentSessionConfig = JSON.parse(JSON.stringify(config));
  await expect(verifySkillSnapshot(reopened)).resolves.toEqual(["example"]);
});

it("preserves the recorded moved skill path when a restricted profile is saved and reopened", async () => {
  const { home, config } = await setup();
  await captureSkillPolicy(config, "claude", { home });
  const previousPath = path.join(home, "previous-host", "example");
  config.profileLaunch!.skillSnapshot!.skills[0].path = previousPath;
  await expect(verifySkillSnapshot(config)).resolves.toEqual(["example"]);

  const reopened: AgentSessionConfig = JSON.parse(JSON.stringify(config));
  expect(reopened.profileLaunch?.skillSnapshot?.skills[0].path).toBe(previousPath);
  const account = path.join(home, "account");
  await writeSkill(path.join(account, "skills", "example"), "different-name");
  await expect(verifySkillSnapshot(reopened, { claudeConfigDir: account })).rejects.toMatchObject({
    code: "ambiguous_skill",
  });
});

it("refuses a restricted moved thread whose skill is not installed here", async () => {
  const { home, config } = await setup();
  await captureSkillPolicy(config, "claude", { home });
  config.profileLaunch!.skillSnapshot!.skills[0].path = path.join(home, "previous-host", "example");
  expect(await verifySkillSnapshot(config)).toEqual(["example"]);
  const snapshot = sessionSkillSnapshot(config)!;
  snapshot.skills.push({
    identity: "missing-skill",
    name: "missing-skill",
    path: path.join(home, "previous-host", "other"),
    sha256: "0".repeat(64),
  });
  await expect(verifySkillSnapshot(config)).rejects.toMatchObject({
    code: "skill_not_installed",
    message: expect.stringContaining("recorded on another computer"),
  });
  expect(snapshot.skills.map((skill) => skill.name)).toEqual(["example", "missing-skill"]);
});

it("refreshes shipped release skills automatically while keeping shared skills steady unless explicitly applied", async () => {
  const { home, directory, skill, config } = await setup();
  delete config.profileLaunch;
  function shared(sha256: string) {
    return { name: "example", identity: skill.identity, sha256, source: null };
  }
  function names(items: readonly { name: string }[] | undefined) {
    return (items ?? []).map((item) => item.name).sort();
  }
  // An unshared personal skill restricts the launch, so the thread records its selection.
  await writeSkill(path.join(home, ".claude/skills/unshared"), "unshared");
  const vorteo = path.join(home, ".claude/skills/paseo");
  await writeSkill(vorteo, "paseo");
  await writeFile(path.join(vorteo, ".paseo-managed-files.json"), "{}");
  await captureSkillPolicy(config, "claude", {
    home,
    nativeDefaults: ["example", "unshared", "paseo"],
    installation: { definitions: [shared(skill.sha256!)], excludedIdentities: [] },
  });
  const recorded = structuredClone(config.skillSnapshot);
  expect(names(recorded?.skills)).toEqual(["example", "paseo"]);

  // An install ships a new paseo while the owner shares a brand-new skill ("added").
  await writeFile(path.join(vorteo, "SKILL.md"), "---\nname: paseo\ndescription: t\n---\nNew");
  const added = path.join(home, ".claude/skills/added");
  await writeSkill(added, "added");
  const installedAfterRelease = (await inventorySkills({ home })).skills;
  function hashOf(items: typeof installedAfterRelease, folder: string): string {
    return items.find((item) => item.path === folder)!.sha256!;
  }
  const shipped = new Map([["paseo", hashOf(installedAfterRelease, vorteo)]]);

  // Automatic release-only refresh (shared: null) takes up the shipped release skill only;
  // newly shared personal skills stay out of running threads until explicitly applied.
  const releaseOnly = await refreshSkillSnapshot(config, { shipped, shared: null }, { home });
  expect(releaseOnly?.changes).toEqual([
    {
      change: "updated",
      name: "paseo",
      version: hashOf(installedAfterRelease, vorteo).slice(0, 7),
    },
  ]);
  replaceSessionSkillSnapshot(config, releaseOnly!.snapshot);
  expect((await verifySkillSnapshot(config))?.sort()).toEqual(["example", "paseo"]);

  // Explicit shared apply updates an edited shared skill and adds the newly shared skill.
  await writeFile(path.join(directory, "SKILL.md"), "---\nname: example\ndescription: t\n---\nNew");
  const installed = (await inventorySkills({ home })).skills;
  const library = [
    shared(hashOf(installed, directory)),
    {
      name: "added",
      identity: "github:example/skills/added",
      sha256: hashOf(installed, added),
      source: { repository: "example/skills", revision: "b".repeat(40), directory: "added" },
    },
  ];
  const trusted = { shipped, shared: library };
  const refreshed = await refreshSkillSnapshot(config, trusted, { home });
  const changes = [...(refreshed?.changes ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  expect(changes).toEqual([
    { change: "added", name: "added", version: "bbbbbbb" },
    { change: "updated", name: "example", version: hashOf(installed, directory).slice(0, 7) },
  ]);
  replaceSessionSkillSnapshot(config, refreshed!.snapshot);
  expect((await verifySkillSnapshot(config))?.sort()).toEqual(["added", "example", "paseo"]);

  // Content the library and the release do not hold is never taken up: the turn still stops.
  const edited = "---\nname: example\ndescription: t\n---\nHand";
  await writeFile(path.join(directory, "SKILL.md"), edited);
  expect(await refreshSkillSnapshot(config, trusted, { home })).toBeNull();
  await expect(verifySkillSnapshot(config)).rejects.toThrow("changed after launch");

  // Without the library (shared: null), a shared skill's change is not taken up.
  replaceSessionSkillSnapshot(config, recorded!);
  expect(await refreshSkillSnapshot(config, { shipped, shared: null }, { home })).toBeNull();

  // On explicit apply, a shared skill removed or switched off leaves the thread cleanly.
  replaceSessionSkillSnapshot(config, refreshed!.snapshot);
  const remaining = { shipped, shared: [library[1]!] };
  const withdrawn = await refreshSkillSnapshot(config, remaining, { home });
  expect(withdrawn?.changes).toEqual([
    { change: "removed", name: "example", version: hashOf(installed, directory).slice(0, 7) },
  ]);
  replaceSessionSkillSnapshot(config, withdrawn!.snapshot);
  expect((await verifySkillSnapshot(config))?.sort()).toEqual(["added", "paseo"]);
});
