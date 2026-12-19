import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { basename } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { spawnProcess, terminateProcess } from "@getpaseo/plugin/server";
import type {
  ProviderAccountLoginChallenge,
  ProviderAccountLoginSession,
  ProviderLaunch,
} from "@getpaseo/plugin/server/provider";

/** The only arguments this sign-in ever runs. Never built from settings, prompts or output. */
export const GROK_DEVICE_LOGIN_ARGS = ["login", "--device-auth"] as const;
const MAX_OUTPUT_BYTES = 64 * 1024;
/** Grok prints its link within seconds; a CLI that does not is stopped. */
const CHALLENGE_TIMEOUT_MS = 30_000;
/** The login service expires the code after 15 minutes; this bounds a stranded process. */
const LOGIN_TIMEOUT_MS = 16 * 60_000;
/** Cancel waits this long for the killed CLI to exit, then lets go of it. */
const EXIT_WAIT_MS = 2_000;
/** After the CLI exits, output still in its pipes gets this long before the pipes are dropped. */
const OUTPUT_GRACE_MS = 250;
const FAILURE = "Grok sign-in did not return a device code. Update the Grok CLI, then try again.";
const CODE = "[A-Z0-9]{4}-[A-Z0-9]{4}";
const LINK = new RegExp(
  `^\\s*https://accounts\\.x\\.ai/oauth2/device\\?user_code=(${CODE})[ \\t]*$`,
  "m",
);
const CONFIRM = new RegExp(`Confirm this code in your browser:\\s*(${CODE})[ \\t]*\\n`);

/**
 * Grok 1.0.112 prints the link and the code on stderr. Only a matching pair is accepted, and
 * the link is rebuilt from the code, so no other output, redirect or parameter reaches the app.
 */
export function parseGrokDeviceChallenge(text: string): ProviderAccountLoginChallenge | undefined {
  const clean = stripVTControlCharacters(text).replaceAll("\r", "");
  const code = CONFIRM.exec(clean)?.[1];
  if (!code || LINK.exec(clean)?.[1] !== code) return undefined;
  return {
    verificationUrl: `https://accounts.x.ai/oauth2/device?user_code=${code}`,
    userCode: code,
  };
}

let running: ChildProcessWithoutNullStreams | null = null;

/**
 * The Grok binary that provider detection resolved, so sign-in runs what the card reported.
 * Anything not named grok, such as a wrapper, falls back to `grok` on the launch PATH.
 */
export function grokLoginCommand(launch: ProviderLaunch): string {
  const name = basename(launch.command).toLowerCase();
  return name === "grok" || name === "grok.exe" ? launch.command : "grok";
}

/** Signs the Host's default Grok CLI in with `grok login --device-auth`, one at a time. */
export function grokDeviceLogin({
  launch,
}: {
  launch: ProviderLaunch;
}): ProviderAccountLoginSession {
  let child: ChildProcessWithoutNullStreams | null = null;
  let stopped = false;
  let stopping: Promise<void> | null = null;
  let exited: Promise<void> = Promise.resolve();
  let release = () => {};

  /** Stops the CLI; a sign-in already showing its code then reports failure. */
  function abort(): Promise<void> {
    stopping ??= kill();
    return stopping;
  }

  /** Cancel and dispose: the service already knows, so nothing is reported. */
  function stop(): Promise<void> {
    stopped = true;
    return abort();
  }

  async function kill(): Promise<void> {
    const target = child;
    if (!target) return;
    if (target.pid && target.exitCode === null && target.signalCode === null) {
      if (process.platform === "win32") {
        await terminateProcess(target).catch(() => target.kill("SIGKILL"));
      } else {
        // The CLI runs in its own process group, so its helpers stop with it.
        try {
          process.kill(-target.pid, "SIGKILL");
        } catch {
          target.kill("SIGKILL");
        }
      }
      // A helper that left the group can hold the pipes open, so wait for exit, not close,
      // and never longer than EXIT_WAIT_MS.
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        exited,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, EXIT_WAIT_MS);
        }),
      ]);
      clearTimeout(timer);
    }
    // Even after the CLI exited, drop the pipes and settle whatever is pending.
    target.stdin.destroy();
    target.stdout.destroy();
    target.stderr.destroy();
    release();
  }

  function start(onComplete: (succeeded: boolean) => void): Promise<ProviderAccountLoginChallenge> {
    if (running || child || stopped) return Promise.reject(new Error(FAILURE));
    // The ACP command override and its arguments are never used here.
    const spawned = spawnProcess(grokLoginCommand(launch), [...GROK_DEVICE_LOGIN_ARGS], {
      env: { ...launch.env, NO_COLOR: "1", TERM: "dumb" },
      shell: false,
      stdio: "pipe",
      detached: process.platform !== "win32",
    });
    child = spawned;
    running = spawned;
    spawned.stdin.end();
    exited = new Promise((resolve) => spawned.once("exit", () => resolve()));
    let issued = false;
    let bytes = 0;
    let text = "";
    // The executor runs at once, so both are set before any output arrives.
    let issue: (challenge: ProviderAccountLoginChallenge) => void = () => {};
    let fail: (error: Error) => void = () => {};
    const challenge = new Promise<ProviderAccountLoginChallenge>((resolve, reject) => {
      issue = resolve;
      fail = reject;
    });
    const challengeTimer = setTimeout(() => void abort(), CHALLENGE_TIMEOUT_MS);
    const loginTimer = setTimeout(() => void abort(), LOGIN_TIMEOUT_MS);
    loginTimer.unref?.();
    function consume(chunk: Buffer) {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) {
        void abort();
        return;
      }
      // Output after the challenge can hold tokens; it is counted, never kept.
      if (issued || stopping) return;
      text += chunk.toString("utf8");
      const parsed = parseGrokDeviceChallenge(text);
      if (!parsed) return;
      text = "";
      issued = true;
      clearTimeout(challengeTimer);
      issue(parsed);
    }
    spawned.stdout.on("data", consume);
    spawned.stderr.on("data", consume);
    spawned.once("error", () => {
      if (running === spawned) running = null;
      fail(new Error(FAILURE));
    });
    let settled = false;
    let exitTimer: NodeJS.Timeout | undefined;
    function finish(code: number | null) {
      if (settled) return;
      settled = true;
      clearTimeout(exitTimer);
      if (running === spawned) running = null;
      clearTimeout(challengeTimer);
      clearTimeout(loginTimer);
      text = "";
      if (!issued) fail(new Error(FAILURE));
      else if (!stopped) onComplete(!stopping && code === 0);
    }
    release = () => finish(null);
    spawned.once("close", finish);
    // A helper the CLI started, such as a browser opener, can hold the pipes open long after the
    // CLI exits, so its exit decides the outcome once remaining output has had OUTPUT_GRACE_MS.
    spawned.once("exit", (code) => {
      exitTimer = setTimeout(() => {
        spawned.stdout.destroy();
        spawned.stderr.destroy();
        finish(code);
      }, OUTPUT_GRACE_MS);
    });
    return challenge;
  }

  return { scope: "grok:default", start, cancel: stop, dispose: stop };
}
