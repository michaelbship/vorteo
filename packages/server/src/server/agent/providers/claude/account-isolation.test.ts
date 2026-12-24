import { existsSync, readdirSync } from "node:fs";
import {
  cp,
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Query } from "@anthropic-ai/claude-agent-sdk";
import type { SkillSnapshot } from "@getpaseo/protocol/skill-library";
import { expect, test, vi } from "vitest";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { createHostKeyStore, hostKeyFile } from "../../../host-keys/host-key-store.js";
import { readPackage } from "../../../orchestration-skills/internal/inventory.js";
import { resolveBundledSkillsDir } from "../../../orchestration-skills/internal/paths.js";
import {
  refreshSkillSnapshot,
  shippedSkillHashes,
} from "../../../orchestration-skills/internal/refresh.js";
import type { AgentSessionConfig } from "../../agent-sdk-types.js";
import { ClaudeAgentClient } from "./agent.js";
import { claudeProjectDirSync } from "./project-dir.js";
import type { ClaudeQueryInput } from "./query.js";

test("session discovery, resumed history and models stay inside each provider's configured account", async () => {
  const root = await mkdtemp(join(tmpdir(), "claude-accounts-"));
  try {
    const cwd = join(root, "project");
    await mkdir(cwd);
    for (const name of ["first", "second"]) {
      const configDir = join(root, name);
      const project = claudeProjectDirSync(cwd, { configDir });
      await mkdir(project, { recursive: true });
      await writeFile(join(configDir, "settings.json"), JSON.stringify({ model: `${name}-model` }));
      await writeFile(
        join(project, `${name}.jsonl`),
        JSON.stringify({
          type: "user",
          uuid: `${name}-message`,
          sessionId: name,
          cwd,
          timestamp: "2026-01-01T00:00:00.000Z",
          message: { role: "user", content: `${name} account prompt` },
        }) + "\n",
      );
    }
    for (const name of ["first", "second"]) {
      const client = new ClaudeAgentClient({
        logger: createTestLogger(),
        resolveVersion: async () => "2.1.246",
        runtimeSettings: { env: { CLAUDE_CONFIG_DIR: join(root, name) } },
      });
      const catalog = await client.fetchCatalog({ cwd });
      expect(catalog.models.some((model) => model.id === `${name}-model`)).toBe(true);
      expect(
        catalog.models.some(
          (model) => model.id === `${name === "first" ? "second" : "first"}-model`,
        ),
      ).toBe(false);
      const sessions = await client.listImportableSessions({ cwd });
      expect(sessions.map((session) => session.providerHandleId)).toEqual([name]);
      const all = await client.listImportableSessions();
      expect(all.map((session) => session.providerHandleId)).toEqual([name]);
      const session = await client.resumeSession({
        provider: "claude",
        sessionId: name,
        metadata: { cwd },
      });
      try {
        const history = [];
        for await (const event of session.streamHistory()) history.push(event);
        expect(history).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              type: "timeline",
              item: expect.objectContaining({
                type: "user_message",
                text: `${name} account prompt`,
              }),
            }),
          ]),
        );
      } finally {
        await session.close();
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function completedTurnQuery(): Query {
  const events: unknown[] = [
    {
      type: "system",
      subtype: "init",
      session_id: "account-skills-session",
      permissionMode: "default",
      model: "opus",
    },
    { type: "assistant", message: { content: "done" } },
    {
      type: "result",
      subtype: "success",
      usage: { input_tokens: 1, cache_read_input_tokens: 0, output_tokens: 1 },
      total_cost_usd: 0,
    },
  ];
  let index = 0;
  return {
    next: vi.fn(async () =>
      index < events.length
        ? { done: false, value: events[index++] }
        : { done: true, value: undefined },
    ),
    return: vi.fn(async () => ({ done: true, value: undefined })),
    interrupt: vi.fn(async () => undefined),
    close: vi.fn(() => undefined),
    setPermissionMode: vi.fn(async () => undefined),
    setModel: vi.fn(async () => undefined),
    supportedModels: vi.fn(async () => [{ value: "opus", displayName: "Opus" }]),
    supportedCommands: vi.fn(async () => []),
    rewindFiles: vi.fn(async () => ({ canRewind: true })),
    [Symbol.asyncIterator]() {
      return this;
    },
  } as Query;
}

/** An invented daemon home and account. Each environment links to its own daemon's home. */
async function accountFixture() {
  const root = await mkdtemp(join(tmpdir(), "claude-account-skills-"));
  const home = join(root, "home");
  const account = join(root, "account");
  const cwd = join(root, "project");
  // Stops the project skill walk at the project instead of the filesystem root.
  await mkdir(join(cwd, ".git"), { recursive: true });
  await mkdir(account);
  // os.homedir() reads HOME on POSIX and USERPROFILE on Windows.
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  return { root, home, account, cwd, daemonSkills: join(home, ".claude", "skills") };
}

async function writeSkill(directory: string, name: string, body: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "SKILL.md"),
    `---\nname: ${name}\ndescription: Test skill.\n---\n${body}\n`,
  );
}

/** Personal skills Claude lists for a config folder: entries of its skills folder with a SKILL.md. */
function listedSkills(configDir: string): string[] {
  const skills = join(configDir, "skills");
  return readdirSync(skills)
    .filter((name) => existsSync(join(skills, name, "SKILL.md")))
    .sort();
}

/** The allow-list a thread records at creation, pinning one skill's current content. */
async function pinnedSnapshot(name: string, directory: string): Promise<SkillSnapshot> {
  const path = await realpath(directory);
  const { hash } = await readPackage(path);
  return {
    capturedAt: "2026-12-15T00:00:00.000Z",
    provider: "claude",
    skills: [{ identity: `content:${hash}`, name, path, sha256: hash }],
  };
}

function accountClient(account: string, onLaunch: (input: ClaudeQueryInput) => void) {
  return new ClaudeAgentClient({
    logger: createTestLogger(),
    resolveBinary: async () => "/test/claude/bin",
    resolveVersion: async () => "2.1.330",
    runtimeSettings: { env: { CLAUDE_CONFIG_DIR: account, VORTEO_CLAUDE_SIGN_IN: "full" } },
    queryFactory: (input) => {
      onLaunch(input);
      return completedTurnQuery();
    },
  });
}

// Claude lists personal skills only from CLAUDE_CONFIG_DIR, which an account sets to its own
// folder, while Vorteo installs its skills in the daemon user's ~/.claude/skills.
test("a thread on an account lists the daemon's skills, and nothing else in its folder changes", async () => {
  const { root, account, cwd, daemonSkills } = await accountFixture();
  try {
    await writeSkill(join(daemonSkills, "paseo"), "paseo", "Vorteo's skill.");
    await writeSkill(join(daemonSkills, "notes"), "notes", "The daemon's notes.");
    await writeSkill(join(account, "skills", "notes"), "notes", "The account's own notes.");
    // A link an earlier launch made to a skill the daemon has since removed, and the owner's own
    // link elsewhere, dangling too.
    await symlink(join(daemonSkills, "retired"), join(account, "skills", "retired"), "dir");
    await symlink(join(root, "elsewhere"), join(account, "skills", "owners-link"), "dir");
    let launchedConfigDir: string | undefined;
    let listedAtLaunch: string[] = [];
    const client = accountClient(account, ({ options }) => {
      launchedConfigDir = options.env?.CLAUDE_CONFIG_DIR;
      listedAtLaunch = listedSkills(account);
    });
    const session = await client.createSession({ provider: "claude", cwd });
    try {
      await session.run("hello");
    } finally {
      await session.close();
    }

    expect(launchedConfigDir).toBe(account);
    expect(listedAtLaunch).toEqual(["notes", "paseo"]);
    expect(await realpath(join(account, "skills", "paseo"))).toBe(
      await realpath(join(daemonSkills, "paseo")),
    );
    expect(await readFile(join(account, "skills", "notes", "SKILL.md"), "utf8")).toContain(
      "The account's own notes.",
    );
    await expect(lstat(join(account, "skills", "retired"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect((await lstat(join(account, "skills", "owners-link"))).isSymbolicLink()).toBe(true);
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

// A model gateway account authenticates via its key helper without an interactive sign-in step,
// so its folder may not exist before its first turn. Creating it securely ensures Turn 1 gets
// Vorteo's skills right away, while chat-only (toolAccess: "none") threads skip skill linking.
test("a gateway account links daemon skills on its first turn, and chat-only threads skip linking", async () => {
  const { root, account, cwd, daemonSkills } = await accountFixture();
  try {
    await writeSkill(join(daemonSkills, "paseo"), "paseo", "Vorteo's skill.");
    const daemonHome = join(root, "daemon-home");
    const gatewayFolder = join(daemonHome, "gateway-accounts", "gateway-redwood");
    const address = "https://gateway.redwood.invalid";
    await mkdir(daemonHome, { recursive: true });
    const keys = createHostKeyStore(daemonHome);
    await keys.save("gateway-redwood", { address, key: "sk-redwood-test" });

    let gatewayListedAtLaunch: string[] = [];
    const gatewayClient = new ClaudeAgentClient({
      logger: createTestLogger(),
      resolveBinary: async () => "/test/claude/bin",
      resolveVersion: async () => "2.1.330",
      gateway: {
        accountId: "gateway-redwood",
        keys,
        plainHttp: false,
        folder: gatewayFolder,
        keyFile: hostKeyFile(daemonHome, "gateway-redwood"),
      },
      runtimeSettings: {
        env: {
          CLAUDE_CONFIG_DIR: gatewayFolder,
          ANTHROPIC_BASE_URL: address,
        },
      },
      queryFactory: () => {
        gatewayListedAtLaunch = listedSkills(gatewayFolder);
        return completedTurnQuery();
      },
    });
    const gatewaySession = await gatewayClient.createSession({ provider: "claude", cwd });
    try {
      await gatewaySession.run("hello gateway");
    } finally {
      await gatewaySession.close();
    }
    expect(gatewayListedAtLaunch).toEqual(["paseo"]);
    expect(await realpath(join(gatewayFolder, "skills", "paseo"))).toBe(
      await realpath(join(daemonSkills, "paseo")),
    );

    // Chat-only (toolAccess: "none") threads must not link daemon skills into the account folder.
    const chatOnlyAccount = join(root, "chat-only-account");
    await mkdir(chatOnlyAccount);
    const chatClient = accountClient(chatOnlyAccount, () => {});
    const chatSession = await chatClient.createSession({
      provider: "claude",
      cwd,
      toolAccess: "none",
    });
    try {
      await chatSession.run("just chatting");
    } finally {
      await chatSession.close();
    }
    expect(existsSync(join(chatOnlyAccount, "skills"))).toBe(false);
    // Keep account referenced to verify no bleed across accounts.
    expect(existsSync(join(account, "skills"))).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

// The launch check pins each selected skill's content. A linked skill is the daemon's own package;
// an account's own skill of the same name is not, and Claude would run it in the pinned one's place.
test("a turn refuses to start when the account's own skill would replace a pinned one", async () => {
  const { root, account, cwd, daemonSkills } = await accountFixture();
  try {
    const pinned = join(daemonSkills, "notes");
    await writeSkill(pinned, "notes", "The daemon's notes.");
    await writeSkill(join(account, "skills", "notes"), "notes", "The account's own notes.");
    let launches = 0;
    const client = accountClient(account, () => {
      launches += 1;
    });
    const session = await client.createSession({
      provider: "claude",
      cwd,
      skillSnapshot: await pinnedSnapshot("notes", pinned),
    });
    try {
      await expect(session.run("hello")).rejects.toThrow(/notes/);
    } finally {
      await session.close();
    }
    expect(launches).toBe(0);
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

// After an install, Vorteo's startup sync rewrites its own skills to the shipped version under
// threads that pinned the earlier one. Before the next turn the daemon pins that content again;
// the check at turn start accepts nothing else.
test("a thread created before an install that changes a shipped skill keeps running; other edits refuse", async () => {
  const { root, account, cwd, daemonSkills } = await accountFixture();
  try {
    const installed = join(daemonSkills, "paseo");
    await writeSkill(installed, "paseo", "The version an earlier install shipped.");
    await writeFile(join(installed, ".paseo-managed-files.json"), "{}");
    const config: AgentSessionConfig = {
      provider: "claude",
      cwd,
      skillSnapshot: await pinnedSnapshot("paseo", installed),
    };
    const client = accountClient(account, () => {});
    const session = await client.createSession(structuredClone(config));
    const trusted = { shipped: await shippedSkillHashes(), shared: null };
    try {
      await cp(join(resolveBundledSkillsDir(), "paseo"), installed, { recursive: true });
      const refreshed = await refreshSkillSnapshot(config, trusted);
      expect(refreshed?.changes).toEqual([
        expect.objectContaining({ change: "updated", name: "paseo" }),
      ]);
      await session.refreshSkills?.(refreshed!.snapshot);
      config.skillSnapshot = refreshed!.snapshot;
      await session.run("after the install");

      await writeSkill(installed, "paseo", "Edited in place.");
      expect(await refreshSkillSnapshot(config, trusted)).toBeNull();
      await expect(session.run("after an edit")).rejects.toMatchObject({ code: "skill_changed" });
    } finally {
      await session.close();
    }
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
