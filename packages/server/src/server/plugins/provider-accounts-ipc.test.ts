import { lstat, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pino from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { DaemonConfigStore } from "../daemon-config-store.js";
import { resolveDaemonVersion } from "../daemon-version.js";
import { BuiltinPluginLoader } from "./builtin/index.js";
import { PluginService } from "./index.js";
import { PluginProcessMessageSchema } from "./plugin-process-protocol.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function createStore(home: string): DaemonConfigStore {
  return new DaemonConfigStore(home, {
    mcp: { injectIntoAgents: true },
    browserTools: { enabled: false },
    providers: {},
    metadataGeneration: { providers: [] },
    autoArchiveAfterMerge: false,
    enableTerminalAgentHooks: false,
    appendSystemPrompt: "",
    pluginsEnabled: true,
    plugins: {},
  });
}

function bindTestSessionHost(service: PluginService): PluginService {
  service.bindPaseoSessionHost({
    async attachPluginSocket(_pluginId, socket) {
      const closed = new Promise<void>((resolve) => {
        socket.once("close", () => resolve());
      });
      socket.on("message", (data) => {
        if (typeof data !== "string") return;
        const message = JSON.parse(data) as { type?: unknown };
        if (message.type !== "hello") return;
        socket.send(
          JSON.stringify({
            type: "session",
            message: {
              type: "status",
              payload: {
                status: "server_info",
                serverId: "plugin-accounts-ipc-test",
                hostname: "plugin-accounts-ipc-test",
                version: resolveDaemonVersion(),
                features: {},
              },
            },
          }),
        );
      });
      return { closed };
    },
  });
  return service;
}

function createService(
  home: string,
  dependencies: ConstructorParameters<typeof PluginService>[3] = {},
): PluginService {
  return bindTestSessionHost(
    new PluginService(
      pino({ level: "silent" }),
      createStore(home),
      resolveDaemonVersion(),
      dependencies,
    ),
  );
}

describe("Plugin worker ProviderAccountSupport IPC bridge", () => {
  it("bridges antigravity-provider accounts metadata, env, directory prep, login session, and signOut across InternalPluginChild", async () => {
    const root = await createTempDir("paseo-ag-ipc-");
    const home = path.join(root, "paseo-home");
    const realHome = path.join(root, "real-home");
    const accountDir = path.join(root, "accounts", "ag-1");
    await mkdir(home, { recursive: true });
    await mkdir(path.join(realHome, ".ssh"), { recursive: true });
    await writeFile(path.join(realHome, ".ssh", "known_hosts"), "example.test\n", "utf8");
    await writeFile(path.join(realHome, ".gitconfig"), "[user]\n\tname = Test\n", "utf8");

    const fakeCli = path.join(root, "fake-agy.mjs");
    await writeFile(
      fakeCli,
      `import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const tokenFile = path.join(process.env.HOME, ".gemini", "antigravity-cli", "antigravity-oauth-token");

if (args.includes("--help")) {
  process.stdout.write("Available subcommands:\\n  login\\n  acp\\n");
  process.exit(0);
}
if (args[0] === "logout") {
  rmSync(tokenFile, { force: true });
  process.stdout.write("Logged out\\n");
  process.exit(0);
}
if (args[0] === "login" && args.includes("--status")) {
  process.stdout.write("Logged in as test@example.com\\n");
  process.exit(0);
}
if (args[0] === "login" && args.includes("--no-browser")) {
  process.stdout.write("Open https://accounts.google.com/o/oauth2/auth?client_id=test \\n");
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    if (!buffer.includes("\\n")) return;
    mkdirSync(path.dirname(tokenFile), { recursive: true });
    writeFileSync(tokenFile, buffer.trim(), "utf8");
    process.stdout.write("Logged in as test@example.com\\n");
    process.exit(0);
  });
}
`,
      "utf8",
    );

    const pluginsRoot = fileURLToPath(new URL("../../../../../plugins", import.meta.url));
    const service = createService(home, {
      builtinPlugins: new BuiltinPluginLoader(pluginsRoot, ["antigravity-provider"]),
    });

    await service.start();
    try {
      const registration = service
        .getProviderRegistrations()
        .find((provider) => provider.id === "antigravity");
      expect(registration).toBeDefined();
      expect(registration?.accounts).toMatchObject({
        loginMode: "oauth-code",
        perEnvironmentSignIn: true,
        signInButtonLabel: "Open Antigravity sign-in",
        codeInputPrompt: "Paste the authorization code or callback URL from Google",
      });
      expect(registration?.accounts?.startFailureMessage).toContain("Antigravity CLI");
      expect(registration?.accounts?.validateOptions).toBeUndefined();
      expect(registration?.accounts?.validateEnv).toEqual(expect.any(Function));
      expect(registration?.accounts?.prepareDirectory).toEqual(expect.any(Function));
      expect(registration?.accounts?.openLoginSession).toEqual(expect.any(Function));
      expect(registration?.accounts?.signOut).toEqual(expect.any(Function));

      await registration!.accounts!.prepareDirectory!({ accountDir, realHome });
      expect((await stat(path.join(accountDir, ".config"))).isDirectory()).toBe(true);
      expect((await lstat(path.join(accountDir, ".ssh"))).isSymbolicLink()).toBe(true);

      const env = await registration!.accounts!.buildEnv({ accountDir });
      expect(env).toMatchObject({
        HOME: accountDir,
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
        GIT_CONFIG_GLOBAL: path.join(realHome, ".gitconfig"),
      });
      expect(await registration!.accounts!.validateEnv!(env, { accountDir })).toBe(true);
      expect(await registration!.accounts!.validateEnv!({ HOME: accountDir }, { accountDir })).toBe(
        false,
      );

      const launch = { command: process.execPath, args: [fakeCli], env: {} };
      const session = await registration!.accounts!.openLoginSession!({ launch, accountDir });
      expect(session.scope).toBe(path.resolve(accountDir));

      let completedWith: boolean | null = null;
      const challenge = await session.start((succeeded) => {
        completedWith = succeeded;
      });
      expect(challenge).toEqual({
        verificationUrl: "https://accounts.google.com/o/oauth2/auth?client_id=test",
        userCode: "",
        inputRequired: true,
      });

      await session.submitCode!("oauth-code-123");
      await expect.poll(() => completedWith).toBe(true);
      expect(await session.readAccountLabel!()).toBe("test@example.com");
      await session.dispose();
      await session.dispose();

      const tokenFile = path.join(
        accountDir,
        ".gemini",
        "antigravity-cli",
        "antigravity-oauth-token",
      );
      expect(await readFile(tokenFile, "utf8")).toBe("oauth-code-123");

      expect(await registration!.accounts!.signOut!({ launch, accountDir })).toEqual({});
      await expect(stat(tokenFile)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await service.stopAllPlugins();
    }
  }, 60_000);

  it("bridges validateOptions, full login lifecycle, cancellation, and signOut over forked subprocess IPC", async () => {
    const root = await createTempDir("paseo-mock-accounts-ipc-");
    const home = path.join(root, "paseo-home");
    const pluginDir = path.join(root, "mock-accounts-plugin");
    const stateFile = path.join(root, "worker-state.json");
    await mkdir(home, { recursive: true });
    await mkdir(pluginDir, { recursive: true });
    await writeFile(
      path.join(pluginDir, "paseo-plugin.json"),
      JSON.stringify({ id: "mock-accounts", requirements: { paseo: ">=0.8.0" } }),
      "utf8",
    );
    await writeFile(
      path.join(pluginDir, "index.server.ts"),
      `import { writeFileSync } from "node:fs";
import type { PluginServerContext } from "@getpaseo/plugin/server";

const stateFile = ${JSON.stringify(stateFile)};
const events = [];
const record = (entry) => {
  events.push(entry);
  writeFileSync(stateFile, JSON.stringify(events), "utf8");
};

export default function contribute(server: PluginServerContext) {
  server.registerProvider({
    id: "mock-accounts-provider",
    label: "Mock Accounts",
    accounts: {
      loginMode: "oauth-code",
      fields: [
        {
          key: "endpoint",
          label: "Endpoint URL",
          kind: "url",
          required: true,
          defaultValue: "https://example.test",
        },
      ],
      perEnvironmentSignIn: false,
      signInButtonLabel: "Sign in to Mock",
      codeInputPrompt: "Paste code",
      startFailureMessage: "Failed to start mock login",
      validateOptions(options) {
        const endpoint = typeof options?.endpoint === "string" ? options.endpoint.trim() : "";
        if (!endpoint.startsWith("https://")) {
          return { ok: false, error: "Endpoint must use https://" };
        }
        return { ok: true, value: { endpoint } };
      },
      buildEnv({ accountDir, options }) {
        return {
          HOME: accountDir,
          MOCK_ENDPOINT: String(options?.endpoint ?? ""),
        };
      },
      validateEnv(env, { accountDir, options }) {
        return env.HOME === accountDir && env.MOCK_ENDPOINT === String(options?.endpoint ?? "");
      },
      async prepareDirectory({ accountDir, realHome }) {
        record({ type: "prepareDirectory", accountDir, realHome });
      },
      async openLoginSession({ launch, accountDir }) {
        record({ type: "open", command: launch.command, accountDir });
        let completeCallback = null;
        let label = null;
        return {
          scope: accountDir,
          async start(onComplete) {
            completeCallback = onComplete;
            return { verificationUrl: "https://example.test/auth", userCode: "CODE-1", inputRequired: true };
          },
          async submitCode(code) {
            label = "acct:" + code;
            completeCallback?.(true);
          },
          async readAccountLabel() {
            return label;
          },
          async cancel() {
            record({ type: "cancel", accountDir });
          },
          async dispose() {
            record({ type: "dispose", accountDir });
          },
        };
      },
      async signOut({ launch, accountDir }) {
        record({ type: "signOut", command: launch.command, accountDir });
        return { warning: "manual revoke advised" };
      },
    },
    async connect() {
      throw new Error("not used");
    },
  });
  return () => {};
}
`,
      "utf8",
    );

    const service = createService(home);
    await service.start();
    try {
      await service.installDirectory({ path: pluginDir });
      const registration = service
        .getProviderRegistrations()
        .find((provider) => provider.id === "mock-accounts-provider");
      expect(registration).toBeDefined();
      expect(registration?.accounts).toMatchObject({
        loginMode: "oauth-code",
        fields: [
          {
            key: "endpoint",
            label: "Endpoint URL",
            kind: "url",
            required: true,
            defaultValue: "https://example.test",
          },
        ],
        perEnvironmentSignIn: false,
        signInButtonLabel: "Sign in to Mock",
        codeInputPrompt: "Paste code",
        startFailureMessage: "Failed to start mock login",
      });
      // Internal capability flags must not leak onto the reconstructed ProviderAccountSupport.
      expect(registration?.accounts).not.toHaveProperty("hasValidateOptions");
      expect(registration?.accounts).not.toHaveProperty("hasOpenLoginSession");

      expect(
        await registration!.accounts!.validateOptions!({ endpoint: "http://insecure.test" }),
      ).toEqual({ ok: false, error: "Endpoint must use https://" });
      expect(
        await registration!.accounts!.validateOptions!({
          endpoint: "  https://api.example.test  ",
        }),
      ).toEqual({ ok: true, value: { endpoint: "https://api.example.test" } });

      const accountDir = path.join(root, "acct-dir");
      const env = await registration!.accounts!.buildEnv({
        accountDir,
        options: { endpoint: "https://api.example.test" },
      });
      expect(env).toEqual({
        HOME: accountDir,
        MOCK_ENDPOINT: "https://api.example.test",
      });
      expect(
        await registration!.accounts!.validateEnv!(env, {
          accountDir,
          options: { endpoint: "https://api.example.test" },
        }),
      ).toBe(true);
      expect(
        await registration!.accounts!.validateEnv!(env, {
          accountDir,
          options: { endpoint: "https://other.test" },
        }),
      ).toBe(false);

      await registration!.accounts!.prepareDirectory!({
        accountDir,
        realHome: path.join(root, "real-home"),
      });

      const launch = { command: "mock-cli", args: [], env: {} };
      const session = await registration!.accounts!.openLoginSession!({ launch, accountDir });
      let completion: boolean | null = null;
      const challenge = await session.start((succeeded) => {
        completion = succeeded;
      });
      expect(challenge).toEqual({
        verificationUrl: "https://example.test/auth",
        userCode: "CODE-1",
        inputRequired: true,
      });
      await session.submitCode!("42");
      await expect.poll(() => completion).toBe(true);
      expect(await session.readAccountLabel!()).toBe("acct:42");
      await session.dispose();

      // Second session exercises cancel + automatic cleanup on plugin disable.
      const cancelledSession = await registration!.accounts!.openLoginSession!({
        launch,
        accountDir: path.join(root, "acct-dir-2"),
      });
      let cancelledCompletion: boolean | null = null;
      await cancelledSession.start((succeeded) => {
        cancelledCompletion = succeeded;
      });
      await cancelledSession.cancel();

      expect(await registration!.accounts!.signOut!({ launch, accountDir })).toEqual({
        warning: "manual revoke advised",
      });

      await service.disablePlugin("mock-accounts");
      expect(cancelledCompletion).toBe(false);

      const recorded = JSON.parse(await readFile(stateFile, "utf8")) as Array<{ type: string }>;
      expect(recorded.map((entry) => entry.type)).toEqual([
        "prepareDirectory",
        "open",
        "dispose",
        "open",
        "cancel",
        "signOut",
        "dispose",
      ]);
    } finally {
      await service.stopAllPlugins();
    }
  }, 60_000);

  it("preserves optional login session methods, orders synchronous completion after start, and enforces strict metadata schema", async () => {
    expect(
      PluginProcessMessageSchema.safeParse({
        type: "ready",
        methods: [],
        providers: [
          {
            id: "bad-provider",
            label: "Bad",
            accounts: { loginMode: "device-code", unexpected: true },
          },
        ],
      }).success,
    ).toBe(false);

    const root = await createTempDir("paseo-sync-complete-ipc-");
    const home = path.join(root, "paseo-home");
    const pluginDir = path.join(root, "device-code-plugin");
    await mkdir(home, { recursive: true });
    await mkdir(pluginDir, { recursive: true });
    await writeFile(
      path.join(pluginDir, "paseo-plugin.json"),
      JSON.stringify({ id: "device-code-plugin", requirements: { paseo: ">=0.8.0" } }),
      "utf8",
    );
    await writeFile(
      path.join(pluginDir, "index.server.ts"),
      `export default function contribute(server) {
  server.registerProvider({
    id: "device-provider",
    label: "Device Provider",
    accounts: {
      loginMode: "device-code",
      buildEnv({ accountDir }) {
        return { HOME: accountDir };
      },
      async openLoginSession({ accountDir }) {
        return {
          scope: accountDir,
          async start(onComplete) {
            onComplete(true);
            return { verificationUrl: "https://example.test/device", userCode: "ABCD-1234" };
          },
          async cancel() {},
          async dispose() {},
        };
      },
    },
    async connect() {
      throw new Error("not used");
    },
  });
  return () => {};
}
`,
      "utf8",
    );

    const service = createService(home);
    await service.start();
    try {
      await service.installDirectory({ path: pluginDir });
      const registration = service
        .getProviderRegistrations()
        .find((provider) => provider.id === "device-provider");
      expect(registration?.accounts).toMatchObject({ loginMode: "device-code" });
      expect(registration?.accounts?.validateOptions).toBeUndefined();
      expect(registration?.accounts?.validateEnv).toBeUndefined();
      expect(registration?.accounts?.prepareDirectory).toBeUndefined();
      expect(registration?.accounts?.signOut).toBeUndefined();

      const session = await registration!.accounts!.openLoginSession!({
        launch: { command: "device-cli", args: [], env: {} },
        accountDir: path.join(root, "acct"),
      });
      expect(session.submitCode).toBeUndefined();
      expect(session.readAccountLabel).toBeUndefined();

      const timeline: string[] = [];
      const challenge = await session.start((succeeded) => {
        timeline.push(`complete:${String(succeeded)}`);
      });
      timeline.push(`challenge:${challenge.userCode}`);
      await expect.poll(() => timeline).toEqual(["challenge:ABCD-1234", "complete:true"]);
      await session.dispose();
    } finally {
      await service.stopAllPlugins();
    }
  }, 60_000);
});
