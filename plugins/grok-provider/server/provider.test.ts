import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { parseGrokDeviceChallenge, spawnGrokLogin } from "./device-login.js";
import { createGrokProvider, grokTransformer } from "./provider.js";

it("caches the version across inspection and status but reads sign-in on every check", async () => {
  const root = await mkdtemp(join(tmpdir(), "grok-cli-"));
  try {
    const script = join(root, "cli.cjs");
    await writeFile(
      script,
      `if(process.argv.slice(2).join()!=="--version") process.exit(1);
      require("node:fs").appendFileSync(process.env.GROK_HOME+"/calls","1");
      console.log("grok 1.0.112 (fixture)")`,
    );
    const provider = createGrokProvider();
    const launch = {
      command: process.execPath,
      args: [script, "agent", "stdio"],
      env: { GROK_HOME: root },
    };
    expect(provider.command).toEqual(["grok", "agent", "stdio"]);
    expect(await provider.status?.({})).toEqual({
      available: false,
      diagnostic: expect.stringContaining("Install"),
    });
    expect(await provider.status?.({ launch })).toMatchObject({
      available: false,
      reason: "sign_in_required",
      diagnostic: expect.stringContaining("device-auth"),
    });
    const failed = { ...launch, args: ["-e", "process.exit(1)", "--", "agent", "stdio"] };
    expect(await provider.status?.({ launch: failed })).toEqual({
      available: false,
      diagnostic: expect.any(String),
    });
    const inspect = provider.installation?.inspect;
    const signal = new AbortController().signal;
    expect(await inspect?.({ launch: { ...launch, resolved: true }, signal })).toEqual({
      status: "installed",
      version: "1.0.112",
    });
    await writeFile(
      join(root, "auth.json"),
      JSON.stringify({ "https://auth.x.ai::fixture": { key: "fixture" } }),
    );
    expect(await provider.status?.({ launch })).toEqual({
      available: true,
      diagnostic: "Grok CLI 1.0.112",
    });
    expect(await readFile(join(root, "calls"), "utf8")).toBe("1");
    await writeFile(script, 'console.log("grok 2.0.0")');
    expect(await provider.status?.({ launch })).toMatchObject({ diagnostic: "Grok CLI 2.0.0" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("distinguishes Grok commands from installed skills", () => {
  for (const name of [
    "goal",
    "compact",
    "workflow",
    "context",
    "session-info",
    "deep-research",
    "always-approve",
    "custom",
  ]) {
    const command = grokTransformer.command?.({ name, description: "" }, { sessionId: "session" });
    expect(command?.kind).toBe(name === "custom" ? "skill" : "command");
  }
});

// Grok 1.0.112's real start output (code replaced), then token text a CLI could print later.
const DEVICE_OUTPUT = [
  "\nTo sign in, open this URL in your browser:\n\n",
  "  https://accounts.x.ai/oauth2/device?user_code=AB12-CD34\n\n",
  "  (Could not open browser automatically — open the URL above manually.)\n\n",
  "Confirm this code in your browser:\n\n  AB12-",
  "CD34\n\n\u001b[90mOnly continue with a code you requested. Don't share it with anyone.\u001b[0m\n\n",
  "Waiting for authorization...\n",
];
const CHALLENGE = {
  userCode: "AB12-CD34",
  verificationUrl: "https://accounts.x.ai/oauth2/device?user_code=AB12-CD34",
};

it("accepts only a matching Grok link and code, and rebuilds the link", () => {
  const confirm = "Confirm this code in your browser:\n\n  AB12-CD34\n";
  const link = (url: string) => `  ${url}\n\n${confirm}`;
  expect(parseGrokDeviceChallenge(DEVICE_OUTPUT.join(""))).toEqual(CHALLENGE);
  for (const output of [
    link("https://accounts.x.ai/oauth2/device?user_code=ZZ99-ZZ99"),
    link("https://accounts.x.ai.example.test/oauth2/device?user_code=AB12-CD34"),
    link("http://accounts.x.ai/oauth2/device?user_code=AB12-CD34"),
    link("https://accounts.x.ai/oauth2/device?user_code=AB12-CD34&next=https://example.test"),
    "  https://accounts.x.ai/oauth2/device?user_code=AB12-CD345\n\nConfirm this code in your browser:\n\n  AB12-CD345\n",
    confirm,
  ])
    expect(parseGrokDeviceChallenge(output)).toBeUndefined();
});

it.runIf(process.platform !== "win32")(
  "signs in with only the fixed arguments, within its limits, one at a time, and stops the CLI",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "grok-login-"));
    const empty = await mkdtemp(join(tmpdir(), "grok-login-path-"));
    try {
      await writeFile(
        join(root, "grok"),
        `#!${process.execPath}
const fs = require("node:fs");
const end = process.env.END;
const { spawn } = require("node:child_process");
const helper = end === "cancel"
  ? spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })
  : end.startsWith("held")
    // A browser opener that leaves the group and keeps the CLI's output pipes open.
    ? spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: ["ignore", "inherit", "inherit"], detached: true })
    : null;
fs.writeFileSync(process.env.GROK_HOME + "/run-" + end, JSON.stringify([process.pid, helper?.pid ?? null, ...process.argv.slice(2)]));
if (end === "flood") process.stderr.write("x".repeat(70 * 1024));
const parts = end === "silent" ? [] : ${JSON.stringify(DEVICE_OUTPUT)};
parts.forEach((part, index) => setTimeout(() => process.stderr.write(part), index * 5));
setTimeout(() => process.stdout.write("access_token=fixture-secret\\n"), 60);
if (end === "ok" || end === "held-ok") setTimeout(() => process.exit(0), 80);
else if (end === "held-fail") setTimeout(() => process.exit(1), 80);
else setInterval(() => {}, 5000);
`,
        { mode: 0o700 },
      );
      const provider = createGrokProvider();
      const alive = (pid: number) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      async function open(end: string, command = join(root, "untrusted"), path = root) {
        return provider.openDeviceLoginSession!({
          launch: {
            command,
            args: ["--flag"],
            env: { HOME: root, GROK_HOME: root, PATH: path, END: end },
          },
          accountDir: root,
        });
      }
      async function run(end: string) {
        return JSON.parse(await readFile(join(root, `run-${end}`), "utf8")) as [
          number,
          number | null,
          ...string[],
        ];
      }
      for (const end of ["cancel", "timeout", "ok", "silent", "flood", "held-ok", "held-fail"]) {
        // A wrapper or hostile name is never run; the resolved grok binary is, even off PATH.
        const session = end === "ok" ? await open(end, join(root, "grok"), empty) : await open(end);
        const complete = vi.fn();
        try {
          if (end === "timeout" || end === "silent")
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          const started = session.start(complete);
          if (end === "silent") {
            await expect.poll(() => run(end).catch(() => null)).not.toBeNull();
            vi.advanceTimersByTime(30_000);
            vi.useRealTimers();
          }
          if (end === "silent" || end === "flood") {
            await expect(started).rejects.toThrow("did not return a device code");
          } else {
            await expect(started).resolves.toEqual(CHALLENGE);
          }
          const [pid, helper, ...args] = await run(end);
          expect(args).toEqual(["login", "--device-auth"]);
          if (end === "ok") await expect.poll(() => complete.mock.calls).toEqual([[true]]);
          else if (end.startsWith("held")) {
            // The CLI's exit decides, although its helper still holds the pipes; the next
            // sign-in may then start.
            await expect
              .poll(() => complete.mock.calls, { timeout: 1500 })
              .toEqual([[end === "held-ok"]]);
            const next = await open("ok", join(root, "grok"), empty);
            const done = vi.fn();
            await expect(next.start(done)).resolves.toEqual(CHALLENGE);
            await expect.poll(() => done.mock.calls).toEqual([[true]]);
            await next.dispose();
            process.kill(helper!, "SIGKILL");
            await expect.poll(() => alive(helper!)).toBe(false);
          } else if (end === "cancel") {
            const second = await open("cancel");
            await expect(second.start(vi.fn())).rejects.toThrow();
            await session.cancel();
            // The whole process group stops, including the CLI's own helpers.
            await expect.poll(() => alive(helper!)).toBe(false);
          } else if (end === "timeout") {
            vi.advanceTimersByTime(16 * 60_000);
            vi.useRealTimers();
            await expect.poll(() => complete.mock.calls).toEqual([[false]]);
          }
          await expect.poll(() => alive(pid)).toBe(false);
          expect(JSON.stringify(complete.mock.calls)).not.toContain("fixture-secret");
        } finally {
          vi.useRealTimers();
          await session.dispose();
        }
      }
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(empty, { recursive: true, force: true });
    }
  },
);

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// A plugin that dies while its sign-in waits must
// not leave the CLI polling, or an approval the app was told had failed could still sign in.
it.skipIf(process.platform === "win32")(
  "stops the sign-in CLI when the plugin that started it goes away",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "grok-login-"));
    try {
      const script = join(root, "cli.cjs");
      await writeFile(script, "console.log(process.pid); setInterval(() => {}, 1000);");
      const child = spawnGrokLogin(process.execPath, [script], process.env);
      const pid = await new Promise<number>((resolve) =>
        child.stdout.once("data", (data) => resolve(Number(String(data).trim()))),
      );
      expect(isRunning(pid)).toBe(true);
      // The plugin's end of the pipe closes, as it does when the plugin process exits.
      child.stdin.destroy();
      await expect.poll(() => isRunning(pid), { timeout: 5000 }).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
