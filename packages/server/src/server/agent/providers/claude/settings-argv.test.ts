import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import pino from "pino";
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeAgentClient } from "./agent.js";

// The switch an installation's service unit sets; spelled out so this test also runs on older builds.
const CLAUDE_SETTING_SOURCES_ENV = "PASEO_CLAUDE_SETTING_SOURCES";

afterEach(() => {
  vi.unstubAllEnvs();
});

test("the real SDK passes the user's settings file contents alongside Paseo flags", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "paseo-claude-settings-argv-"));
  const capturePath = path.join(cwd, "argv.json");
  const binaryPath = path.join(cwd, "capture.mjs");
  const settingsPath = path.join(cwd, "settings.json");
  const userSettings = {
    env: { ENABLE_TOOL_SEARCH: "false" },
    permissions: { deny: ["Monitor"] },
  };
  try {
    // A CLI fixture records the real SDK's arguments without making a model request.
    await fs.writeFile(
      binaryPath,
      `import fs from "node:fs";
const argv = process.argv.slice(2);
const value = argv[argv.indexOf("--settings") + 1];
fs.writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify({ argv, settings: fs.readFileSync(value, "utf8") }));`,
    );
    await fs.writeFile(settingsPath, JSON.stringify(userSettings));
    const client = new ClaudeAgentClient({
      logger: pino({ level: "silent" }),
      resolveBinary: async () => binaryPath,
    });
    const session = await client.createSession({
      provider: "claude",
      cwd,
      model: "claude-opus-5-5",
      providerOptions: { extraArgs: { settings: settingsPath } },
    });
    try {
      await session.startTurn("hello");
    } finally {
      await session.close();
    }
    // The settings reach Claude through a private file, never inline on the command line.
    const captured: { argv: string[]; settings: string } = JSON.parse(
      await fs.readFile(capturePath, "utf8"),
    );
    expect(captured.argv).toContain("--settings");
    expect(JSON.parse(captured.settings)).toEqual({ ...userSettings, fastMode: false });
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test("the bearer token and settings values never reach Claude's command line", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "paseo-claude-secret-argv-"));
  const capturePath = path.join(cwd, "capture.json");
  const binaryPath = path.join(cwd, "capture.mjs");
  const token = "fake-agent-token-7f3c9e2a";
  const settingsSecret = "fake-settings-secret-41d8";
  const settingsPath = path.join(cwd, "settings.json");
  try {
    // A user's settings file may hold credentials in its env block; Vorteo folds it into --settings.
    await fs.writeFile(settingsPath, JSON.stringify({ env: { EXAMPLE_API_KEY: settingsSecret } }));
    // The fixture records argv and, while it is still running, what each config flag points at.
    await fs.writeFile(
      binaryPath,
      `import fs from "node:fs";
import path from "node:path";
const argv = process.argv.slice(2);
const files = {};
for (const flag of ["--mcp-config", "--settings"]) {
  const index = argv.indexOf(flag);
  const value = index >= 0 ? argv[index + 1] : undefined;
  if (value === undefined || !path.isAbsolute(value)) continue;
  files[flag] = {
    path: value,
    content: fs.readFileSync(value, "utf8"),
    fileMode: fs.statSync(value).mode & 0o777,
    dirMode: fs.statSync(path.dirname(value)).mode & 0o777,
  };
}
fs.writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify({ argv, files }));`,
    );
    const client = new ClaudeAgentClient({
      logger: pino({ level: "silent" }),
      resolveBinary: async () => binaryPath,
    });
    const session = await client.createSession({
      provider: "claude",
      cwd,
      model: "claude-opus-5-5",
      mcpServers: {
        paseo: {
          type: "http",
          url: "http://127.0.0.1:6767/mcp/agents?callerAgentId=a1",
          headers: { Authorization: `Bearer ${token}` },
        },
      },
      providerOptions: { extraArgs: { settings: settingsPath } },
    });
    try {
      await session.startTurn("hello");
    } finally {
      await session.close();
    }
    const captured: {
      argv: string[];
      files: Record<string, { path: string; content: string; fileMode: number; dirMode: number }>;
    } = JSON.parse(await fs.readFile(capturePath, "utf8"));
    expect(
      captured.argv.filter((arg) => arg.includes(token) || arg.includes(settingsSecret)),
    ).toEqual([]);
    const mcpConfig = captured.files["--mcp-config"];
    const settings = captured.files["--settings"];
    expect(mcpConfig?.content).toContain(token);
    expect(settings?.content).toContain(settingsSecret);
    for (const file of [mcpConfig!, settings!]) {
      expect(file.fileMode).toBe(0o600);
      expect(file.dirMode).toBe(0o700);
    }
    // The private folder goes away with the Claude process.
    await expect(fs.stat(path.dirname(mcpConfig!.path))).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test.each([
  { switchValue: undefined, strict: false, expected: "--setting-sources=user,project,local" },
  { switchValue: "user", strict: false, expected: "--setting-sources=user" },
  { switchValue: undefined, strict: true, expected: "--setting-sources=user" },
])(
  "the setting-sources switch $switchValue (strict: $strict) launches Claude with $expected",
  async ({ switchValue, strict, expected }) => {
    if (switchValue !== undefined) vi.stubEnv(CLAUDE_SETTING_SOURCES_ENV, switchValue);
    if (strict) vi.stubEnv("PASEO_REPOSITORY_ISOLATION", "strict");
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "paseo-claude-setting-sources-"));
    const capturePath = path.join(cwd, "argv.json");
    const binaryPath = path.join(cwd, "capture.mjs");
    try {
      await fs.writeFile(
        binaryPath,
        `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify(process.argv.slice(2)));`,
      );
      const client = new ClaudeAgentClient({
        logger: pino({ level: "silent" }),
        resolveBinary: async () => binaryPath,
      });
      const session = await client.createSession({
        provider: "claude",
        cwd,
        model: "claude-opus-5-5",
      });
      try {
        await session.startTurn("hello");
      } finally {
        await session.close();
      }
      const argv: string[] = JSON.parse(await fs.readFile(capturePath, "utf8"));
      expect(argv.filter((arg) => arg.startsWith("--setting-sources"))).toEqual([expected]);
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  },
);

test("strict isolation refuses a provider option that widens the setting sources", async () => {
  vi.stubEnv("PASEO_REPOSITORY_ISOLATION", "strict");
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "paseo-claude-widened-sources-"));
  const capturePath = path.join(cwd, "argv.json");
  const binaryPath = path.join(cwd, "capture.mjs");
  try {
    await fs.writeFile(
      binaryPath,
      `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify(process.argv.slice(2)));`,
    );
    const client = new ClaudeAgentClient({
      logger: pino({ level: "silent" }),
      resolveBinary: async () => binaryPath,
    });
    const session = await client.createSession({
      provider: "claude",
      cwd,
      model: "claude-opus-5-5",
      providerOptions: { extraArgs: { "setting-sources": "user,project,local" } },
    });
    try {
      await session.startTurn("hello").catch(() => undefined);
    } finally {
      await session.close();
    }
    // Claude never started, so no project or local settings could load.
    await expect(fs.stat(capturePath)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
