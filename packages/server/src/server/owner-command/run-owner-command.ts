import stripAnsi from "strip-ansi";

import { spawnProcess } from "../../utils/spawn.js";
import { buildStringCommandShellInvocation } from "../../utils/string-command-shell.js";
import { terminateWithTreeKill } from "../../utils/tree-kill.js";

/** Characters of output kept for the thread and the agent: the start and the end. */
export const OWNER_COMMAND_OUTPUT_LIMIT = 30_000;
export const OWNER_COMMAND_TIMEOUT_MS = 60 * 60 * 1000;
const ESCAPE = String.fromCharCode(27);
/** How long output may still arrive after the command itself has ended. */
const OUTPUT_DRAIN_MS = 500;

export type OwnerCommandOutcome = "exited" | "timed-out" | "failed" | "canceled";

export interface OwnerCommandResult {
  outcome: OwnerCommandOutcome;
  exitCode?: number;
  output: string;
}

export interface RunOwnerCommandOptions {
  command: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Aborting cancels the command. */
  signal: AbortSignal;
  timeoutMs?: number;
  onOutput?: (output: string) => void;
}

export type OwnerCommandRunner = (options: RunOwnerCommandOptions) => Promise<OwnerCommandResult>;

/** Keeps the first and last halves of a long output and counts what fell between them. */
export class OwnerCommandOutput {
  private head = "";
  private tail = "";
  private total = 0;
  private readonly half: number;

  constructor(limit: number = OWNER_COMMAND_OUTPUT_LIMIT) {
    this.half = Math.floor(limit / 2);
  }

  append(text: string): void {
    this.total += text.length;
    const room = this.half - this.head.length;
    if (room > 0) {
      this.head += text.slice(0, room);
      text = text.slice(room);
    }
    if (text.length > 0) this.tail = (this.tail + text).slice(-this.half);
  }

  text(): string {
    const omitted = this.total - this.head.length - this.tail.length;
    if (omitted <= 0) return this.head + this.tail;
    return `${this.head}\n[... ${omitted} characters left out ...]\n${this.tail}`;
  }
}

/**
 * The owner's login shell, so PATH and tools match a terminal. The command gets no keyboard
 * input: one that asks for typed input fails or is stopped at the time limit.
 */
function ownerCommandInvocation(
  command: string,
  env: NodeJS.ProcessEnv,
): { shell: string; args: string[] } {
  if (process.platform === "win32") return buildStringCommandShellInvocation({ command });
  return { shell: env.SHELL || "/bin/sh", args: ["-l", "-c", command] };
}

export const runOwnerCommand: OwnerCommandRunner = async (options) => {
  const output = new OwnerCommandOutput();
  let stopped: "canceled" | "timed-out" | null = null;
  let termination: Promise<unknown> | null = null;

  // Each stream keeps the start of a colour or cursor sequence that a chunk cut in two, so
  // the rest can join it before both are removed.
  const reader = () => {
    let held = "";
    return (chunk: string) => {
      const joined = held + chunk;
      const start = joined.lastIndexOf(ESCAPE);
      const cut = start >= 0 && /^.(?:\[[0-9;?]*)?$/s.test(joined.slice(start)) ? start : -1;
      held = cut >= 0 ? joined.slice(cut) : "";
      const text = stripAnsi(cut >= 0 ? joined.slice(0, cut) : joined);
      if (!text) return;
      output.append(text);
      options.onOutput?.(output.text());
    };
  };

  const invocation = ownerCommandInvocation(options.command, options.env);
  const child = spawnProcess(invocation.shell, invocation.args, {
    cwd: options.cwd,
    env: options.env,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const stop = (reason: "canceled" | "timed-out") => {
    stopped ??= reason;
    termination ??= terminateWithTreeKill(child, {
      gracefulTimeoutMs: 1000,
      forceTimeoutMs: 1000,
    });
  };
  const cancel = () => stop("canceled");
  const timer = setTimeout(() => stop("timed-out"), options.timeoutMs ?? OWNER_COMMAND_TIMEOUT_MS);
  if (options.signal.aborted) cancel();
  else options.signal.addEventListener("abort", cancel, { once: true });

  // Decoded as text by the stream, so a character split across chunks arrives whole.
  child.stdout?.setEncoding("utf8").on("data", reader());
  child.stderr?.setEncoding("utf8").on("data", reader());
  const ended = await new Promise<{ exitCode: number | null; note?: string }>((resolve) => {
    const end = (code: number | null, signal: NodeJS.Signals | null) =>
      resolve({
        exitCode: typeof code === "number" ? code : null,
        note: signal ? `\n[ended by signal ${signal}]` : undefined,
      });
    child.once("error", (error) => resolve({ exitCode: null, note: error.message }));
    child.once("close", end);
    // A process the command left in the background can hold the output open for as long
    // as it lives. The command itself has ended, so its last output gets a moment to
    // arrive and the thread is not kept busy by what it left behind.
    child.once("exit", (code, signal) => {
      setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        end(code, signal);
      }, OUTPUT_DRAIN_MS).unref();
    });
  });
  clearTimeout(timer);
  options.signal.removeEventListener("abort", cancel);
  await termination;

  if (stopped) return { outcome: stopped, output: output.text() };
  if (ended.note) output.append(ended.note);
  if (ended.exitCode === null) return { outcome: "failed", output: output.text() };
  return { outcome: "exited", exitCode: ended.exitCode, output: output.text() };
};
