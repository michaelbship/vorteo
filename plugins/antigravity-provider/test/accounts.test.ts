import { lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProviderLaunch } from "@getpaseo/plugin/server/provider";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAntigravityAccountSupport, withIsolatedAccountQueue } from "../server/accounts.js";
import { createAntigravityProvider } from "../server/provider.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeFakeAgy(
  source: string,
): Promise<{ script: string; launch: ProviderLaunch; logFile: string }> {
  const dir = await makeTempDir("paseo-agy-accounts-");
  const script = path.join(dir, "agy.cjs");
  const logFile = path.join(dir, "invocations.ndjson");
  await writeFile(script, source, { mode: 0o755 });
  return {
    script,
    logFile,
    launch: {
      command: process.execPath,
      args: [script, "acp"],
      env: { AGY_TEST_LOG: logFile },
    },
  };
}

function tokenPath(accountDir: string): string {
  return path.join(accountDir, ".gemini", "antigravity-cli", "antigravity-oauth-token");
}

describe("antigravity account support", () => {
  it("attaches account support to the provider", () => {
    const provider = createAntigravityProvider();
    expect(provider.accounts).toBeDefined();
    expect(provider.accounts).toMatchObject({
      loginMode: "oauth-code",
      signInButtonLabel: "Open Antigravity sign-in",
      codeInputPrompt: "Paste the authorization code or callback URL from Google",
      startFailureMessage:
        "Could not start Antigravity sign-in. Check that the Antigravity CLI (agy) is installed on the Host, then try again.",
    });
    expect("perEnvironmentSignIn" in (provider.accounts ?? {})).toBe(false);
  });

  it("builds, validates, and prepares isolated account directories", async () => {
    vi.stubEnv("VORTEO_HEAVY_QUEUE_DIR", "");
    try {
      const accounts = createAntigravityAccountSupport();
      const realHome = await makeTempDir("paseo-agy-real-home-");
      const accountDir = path.join(await makeTempDir("paseo-agy-acct-parent-"), "account-1");

      await mkdir(path.join(realHome, ".ssh"), { recursive: true });
      await mkdir(path.join(realHome, ".local", "bin"), { recursive: true });
      await mkdir(path.join(realHome, ".local", "share"), { recursive: true });
      await mkdir(path.join(realHome, ".gemini"), { recursive: true });
      await writeFile(path.join(realHome, ".gitconfig"), "[user]\n\tname = Test\n");

      await accounts.prepareDirectory!({ accountDir, realHome });

      const configInfo = await lstat(path.join(accountDir, ".config"));
      expect(configInfo.isDirectory()).toBe(true);
      expect(configInfo.isSymbolicLink()).toBe(false);
      expect((await lstat(path.join(accountDir, ".ssh"))).isSymbolicLink()).toBe(true);
      await expect(lstat(path.join(accountDir, ".gemini"))).rejects.toThrow();

      expect((await lstat(path.join(accountDir, ".local"))).isDirectory()).toBe(true);
      expect((await lstat(path.join(accountDir, ".local", "bin"))).isSymbolicLink()).toBe(true);
      await expect(lstat(path.join(accountDir, ".local", "share"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      const env = await accounts.buildEnv({ accountDir });
      expect(env).toEqual({
        HOME: accountDir,
        VORTEO_HEAVY_QUEUE_DIR: path.join(
          realHome,
          ".local",
          "share",
          "vorteo-host",
          "state",
          "heavy-jobs",
        ),
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
        SSH_CONNECTION: "1 2 3 4",
        GEMINI_API_KEY: "",
        AGY_ADC_AUTH: "",
        GOOGLE_GEMINI_BASE_URL: "",
        GIT_CONFIG_GLOBAL: path.join(realHome, ".gitconfig"),
      });

      const existingLaunch = { command: process.execPath, args: [], env: { HOME: accountDir } };
      expect(withIsolatedAccountQueue(existingLaunch).env.VORTEO_HEAVY_QUEUE_DIR).toBe(
        env.VORTEO_HEAVY_QUEUE_DIR,
      );
      expect(await accounts.validateEnv!(env, { accountDir })).toBe(true);
      expect(
        await accounts.validateEnv!(
          { HOME: accountDir, SSH_CONNECTION: "1.2.3.4 22 5.6.7.8 22" },
          { accountDir },
        ),
      ).toBe(true);
      expect(await accounts.validateEnv!({ HOME: accountDir }, { accountDir })).toBe(false);
      expect(
        await accounts.validateEnv!(
          { HOME: "/different/dir", AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" },
          { accountDir },
        ),
      ).toBe(false);

      // Without .gitconfig in realHome, GIT_CONFIG_GLOBAL is omitted.
      const noGitHome = await makeTempDir("paseo-agy-nogit-home-");
      const accountDir2 = path.join(await makeTempDir("paseo-agy-acct2-parent-"), "account-2");
      await accounts.prepareDirectory!({ accountDir: accountDir2, realHome: noGitHome });
      expect(await accounts.buildEnv({ accountDir: accountDir2 })).toEqual({
        HOME: accountDir2,
        VORTEO_HEAVY_QUEUE_DIR: path.join(
          noGitHome,
          ".local",
          "share",
          "vorteo-host",
          "state",
          "heavy-jobs",
        ),
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
        SSH_CONNECTION: "1 2 3 4",
        GEMINI_API_KEY: "",
        AGY_ADC_AUTH: "",
        GOOGLE_GEMINI_BASE_URL: "",
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("preserves the operator's heavy queue override for isolated accounts", async () => {
    const accounts = createAntigravityAccountSupport();
    const realHome = await makeTempDir("paseo-agy-real-home-");
    const accountDir = await makeTempDir("paseo-agy-account-");
    const queueDir = path.join(realHome, "custom-queue");
    await accounts.prepareDirectory!({ accountDir, realHome });
    vi.stubEnv("VORTEO_HEAVY_QUEUE_DIR", queueDir);
    try {
      expect((await accounts.buildEnv({ accountDir })).VORTEO_HEAVY_QUEUE_DIR).toBe(queueDir);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("supports agy 1.5.18 acp --login flow, label capture, token check, and logout fallback", async () => {
    const accounts = createAntigravityAccountSupport();
    const accountDir = await makeTempDir("paseo-agy-1518-");
    const oauthUrl =
      "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=test-client&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback";
    const { launch, logFile } = await writeFakeAgy(`
      const fs = require("node:fs");
      const path = require("node:path");
      const args = process.argv.slice(2);
      fs.appendFileSync(
        process.env.AGY_TEST_LOG,
        JSON.stringify({
          args,
          cwd: process.cwd(),
          home: process.env.HOME,
          forceFile: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE,
          ssh: process.env.SSH_CONNECTION,
        }) + "\\n"
      );
      if (args.includes("--help")) {
        process.stdout.write("Available subcommands:\\n  acp  Start ACP server\\n  help  Help\\n");
        process.exit(0);
      }
      if (args.includes("--version")) {
        process.stdout.write("1.5.18\\n");
        process.exit(0);
      }
      if (args[0] === "logout") {
        process.stderr.write('Error: unexpected argument "logout".\\n');
        process.exit(2);
      }
      if (args[0] === "acp" && args[1] === "--login") {
        const url = ${JSON.stringify(oauthUrl)};
        process.stdout.write("Open this link:\\n\\n  \\u001b[36m" + url.slice(0, 48));
        setTimeout(() => {
          process.stdout.write(url.slice(48) + "\\u001b[0m\\n\\nPaste code:\\n");
        }, 15);
        process.stdin.once("data", (chunk) => {
          const input = chunk.toString("utf8");
          if (input !== "https://antigravity.google/oauth-callback?code=auth-123&state=xyz\\n") {
            process.stderr.write("Unexpected stdin: " + JSON.stringify(input) + "\\n");
            process.exit(1);
          }
          const token = path.join(
            process.env.HOME,
            ".gemini",
            "antigravity-cli",
            "antigravity-oauth-token",
          );
          fs.mkdirSync(path.dirname(token), { recursive: true });
          fs.writeFileSync(token, JSON.stringify({ access_token: "tok" }));
          process.stdout.write("Logged in as user@example.com.\\n");
          process.exit(0);
        });
        return;
      }
      process.exit(1);
    `);

    const session = await accounts.openLoginSession!({ launch, accountDir });
    const completions: boolean[] = [];
    const challenge = await session.start((succeeded) => completions.push(succeeded));
    expect(challenge).toEqual({
      verificationUrl: oauthUrl,
      userCode: "",
      inputRequired: true,
    });

    await session.submitCode!(
      "  https://antigravity.google/oauth-callback?code=auth-123&state=xyz  ",
    );
    await expect.poll(() => completions).toEqual([true]);
    expect(await session.readAccountLabel!()).toBe("user@example.com");

    const entries = (await readFile(logFile, "utf8"))
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            args: string[];
            cwd: string;
            home: string;
            forceFile: string;
            ssh: string;
          },
      );
    const loginCall = entries.find((entry) => entry.args[0] === "acp");
    expect(loginCall).toEqual({
      args: ["acp", "--login"],
      cwd: await realpath(accountDir),
      home: accountDir,
      forceFile: "1",
      ssh: "1 2 3 4",
    });

    // Sign out falls back to deleting the token file when logout is unsupported (exit 2).
    expect((await stat(tokenPath(accountDir))).isFile()).toBe(true);
    expect(await accounts.signOut!({ launch, accountDir })).toEqual({});
    await expect(stat(tokenPath(accountDir))).rejects.toThrow();

    await session.dispose();
  });

  it("reports failure on 1.5.18 exit 0 when token file was not written", async () => {
    const accounts = createAntigravityAccountSupport();
    const accountDir = await makeTempDir("paseo-agy-1518-notoken-");
    const oauthUrl = "https://accounts.google.com/o/oauth2/auth?client_id=test";
    const { launch } = await writeFakeAgy(`
      const args = process.argv.slice(2);
      if (args.includes("--help")) {
        process.stdout.write("Available subcommands:\\n  acp  Start ACP server\\n");
        process.exit(0);
      }
      if (args[0] === "acp" && args[1] === "--login") {
        process.stdout.write(${JSON.stringify(oauthUrl)} + "\\n");
        process.stdin.once("data", () => process.exit(0));
        return;
      }
      process.exit(1);
    `);

    const session = await accounts.openLoginSession!({ launch, accountDir });
    const completions: boolean[] = [];
    await session.start((succeeded) => completions.push(succeeded));
    await session.submitCode!("valid-code");
    await expect.poll(() => completions).toEqual([false]);
    await session.dispose();
  });

  it("supports agy 1.5.30 login --no-browser, login --status, and logout flow", async () => {
    const accounts = createAntigravityAccountSupport();
    const accountDir = await makeTempDir("paseo-agy-1530-");
    const oauthUrl = "https://accounts.google.com/o/oauth2/auth?client_id=v1530";
    const { launch, logFile } = await writeFakeAgy(`
      const fs = require("node:fs");
      const path = require("node:path");
      const args = process.argv.slice(2);
      fs.appendFileSync(process.env.AGY_TEST_LOG, JSON.stringify(args) + "\\n");
      const marker = path.join(process.env.HOME, ".config", "antigravity", "signed-in");
      if (args.includes("--help")) {
        process.stdout.write("Available subcommands:\\n  acp  Start ACP\\n  login  Sign in\\n  logout  Sign out\\n");
        process.exit(0);
      }
      if (args[0] === "login" && args[1] === "--no-browser") {
        process.stdout.write(${JSON.stringify(oauthUrl)} + "\\n");
        process.stdin.once("data", (chunk) => {
          if (chunk.toString("utf8").trim() !== "code-1530") process.exit(1);
          fs.mkdirSync(path.dirname(marker), { recursive: true });
          fs.writeFileSync(marker, "pro@example.com");
          process.exit(0);
        });
        return;
      }
      if (args[0] === "login" && args[1] === "--status") {
        if (!fs.existsSync(marker)) {
          process.stdout.write("Not logged in\\n");
          process.exit(1);
        }
        process.stdout.write("Signed in as " + fs.readFileSync(marker, "utf8") + " (Work)\\n");
        process.exit(0);
      }
      if (args[0] === "logout") {
        if (process.env.AGY_LOGOUT_FAIL === "1") {
          process.stderr.write("keychain locked\\n");
          process.exit(1);
        }
        fs.rmSync(marker, { force: true });
        process.exit(0);
      }
      process.exit(1);
    `);

    const session = await accounts.openLoginSession!({ launch, accountDir });
    const completions: boolean[] = [];
    const challenge = await session.start((succeeded) => completions.push(succeeded));
    expect(challenge).toEqual({
      verificationUrl: oauthUrl,
      userCode: "",
      inputRequired: true,
    });

    await session.submitCode!("code-1530");
    await expect.poll(() => completions).toEqual([true]);
    expect(await session.readAccountLabel!()).toBe("pro@example.com");

    const invocations = (await readFile(logFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);
    expect(invocations).toContainEqual(["login", "--no-browser"]);
    expect(invocations).toContainEqual(["login", "--status"]);
    expect(invocations).not.toContainEqual(["acp", "--login"]);

    expect(await accounts.signOut!({ launch, accountDir })).toEqual({});
    expect(
      await accounts.signOut!({
        launch: { ...launch, env: { ...launch.env, AGY_LOGOUT_FAIL: "1" } },
        accountDir,
      }),
    ).toEqual({ warning: "keychain locked" });

    await session.dispose();
  });

  it("rejects invalid codes and cleans up on cancel and startup timeout", async () => {
    const accounts = createAntigravityAccountSupport({ startupTimeoutMs: 120 });
    const accountDir = await makeTempDir("paseo-agy-cancel-");
    const oauthUrl = "https://accounts.google.com/o/oauth2/auth?client_id=cancel";
    const { launch: cancelLaunch } = await writeFakeAgy(`
      const args = process.argv.slice(2);
      if (args.includes("--help")) {
        process.stdout.write("Available subcommands:\\n  acp\\n");
        process.exit(0);
      }
      if (args[0] === "acp" && args[1] === "--login") {
        process.stdout.write(${JSON.stringify(oauthUrl)} + "\\n");
        process.stdin.resume();
        return;
      }
    `);

    const session = await accounts.openLoginSession!({ launch: cancelLaunch, accountDir });
    const completions: boolean[] = [];
    await session.start((succeeded) => completions.push(succeeded));

    await expect(session.submitCode!("")).rejects.toThrow();
    await expect(session.submitCode!("   ")).rejects.toThrow();
    await expect(session.submitCode!("line1\nline2")).rejects.toThrow();
    await expect(session.submitCode!("bad\x00code")).rejects.toThrow();
    await expect(session.submitCode!("has space")).rejects.toThrow();
    await expect(session.submitCode!("a".repeat(4097))).rejects.toThrow();

    await session.cancel();
    expect(completions).toEqual([]);
    await expect(session.submitCode!("late-code")).rejects.toThrow("no longer accepting");

    // Startup timeout rejects with startFailureMessage and kills child cleanly.
    const { launch: hangLaunch } = await writeFakeAgy(`
      const args = process.argv.slice(2);
      if (args.includes("--help")) {
        process.stdout.write("Available subcommands:\\n  acp\\n");
        process.exit(0);
      }
      process.stdin.resume();
    `);
    const timedOutSession = await accounts.openLoginSession!({
      launch: hangLaunch,
      accountDir,
    });
    const timedOutCompletions: boolean[] = [];
    await expect(
      timedOutSession.start((succeeded) => timedOutCompletions.push(succeeded)),
    ).rejects.toThrow(accounts.startFailureMessage!);
    expect(timedOutCompletions).toEqual([]);
    await timedOutSession.dispose();
  });
});
