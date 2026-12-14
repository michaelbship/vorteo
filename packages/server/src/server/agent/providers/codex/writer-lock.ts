import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import type { NativeSessionHolder } from "../../native-session-busy.js";

// Codex refuses `thread/resume` with JSON-RPC -32600 and only this text when another process
// holds the thread's writer lock (`thread-writer-locks/<id>.lock`, flock'ed while loaded).
const WRITER_CONFLICT = /already has an active (?:writer|live local writer)/;
/** The whole lookup, however many processes it reads, answers within this. */
const LOOKUP_DEADLINE_MS = 3_000;
const PROGRAM_NAME_LIMIT = 64;
const ANCESTOR_LIMIT = 4;

export function isCodexWriterConflict(error: unknown): boolean {
  for (let current = error, depth = 0; current && depth < 8; depth++) {
    const message = current instanceof Error ? current.message : String(current);
    if (WRITER_CONFLICT.test(message)) return true;
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}

export type CodexThreadWriterLookup = (input: {
  codexHome: string;
  threadId: string;
}) => Promise<NativeSessionHolder | null>;

type CommandRunner = (command: string, args: string[], timeoutMs: number) => Promise<string>;

const execFileAsync = promisify(execFile);
const runCommand: CommandRunner = async (command, args, timeoutMs) =>
  (await execFileAsync(command, args, { timeout: timeoutMs, encoding: "utf8" })).stdout;

interface ProcessInfo {
  ppid: number;
  /** The executable's full path, spaces included. */
  executable: string;
  args: string;
}

/**
 * Names the program holding a Codex thread's writer lock, or null when nothing holds it or the
 * holder exited meanwhile. Throws when it cannot tell (no `lsof`, the deadline passed); callers
 * treat that as an unnamed holder. The lock file
 * holds no owner, so this asks the operating system which process has it open. Only the
 * program's kind and a short executable name leave this function, never its arguments.
 */
export async function findCodexThreadWriter(
  input: { codexHome: string; threadId: string },
  options: { run?: CommandRunner; daemonPid?: number; deadlineMs?: number } = {},
): Promise<NativeSessionHolder | null> {
  const run = options.run ?? runCommand;
  const deadline = Date.now() + (options.deadlineMs ?? LOOKUP_DEADLINE_MS);
  const ask = async (command: string, args: string[]): Promise<string | null> => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("The holder lookup ran out of time.");
    try {
      return await run(command, args, remaining);
    } catch (error) {
      // Exit status 1 is an answer: lsof found no holder, or ps found no such process.
      if ((error as { code?: unknown }).code === 1) return null;
      throw error;
    }
  };
  const lock = path.join(input.codexHome, "thread-writer-locks", `${input.threadId}.lock`);
  const listed = await ask("lsof", ["-t", "--", lock]);
  const pids = (listed ?? "")
    .split(/\s+/)
    .map(Number)
    .filter((pid) => Number.isInteger(pid) && pid > 0);
  for (const pid of pids) {
    const holder = await readProcess(ask, pid);
    if (!holder) continue;
    // An app-server this daemon runs, directly or under its durable session host, is ours, even
    // the copy bundled in ChatGPT.app that Vorteo falls back to when codex is not on its PATH.
    if (
      holder.args.split(/\s+/).includes("app-server") &&
      (await startedByVorteo(ask, holder.ppid, options.daemonPid ?? process.pid))
    )
      return { kind: "vorteo" };
    return describeCodexWriterProgram(holder);
  }
  return null;
}

async function readProcess(
  ask: (command: string, args: string[]) => Promise<string | null>,
  pid: number,
): Promise<ProcessInfo | null> {
  // `comm` last keeps a path with spaces whole; arguments come from a separate read.
  const head = (await ask("ps", ["-o", "ppid=,comm=", "-p", String(pid)]))?.trim();
  const match = head ? /^(\d+)\s+(.*)$/s.exec(head) : null;
  if (!match) return null;
  const args = (await ask("ps", ["-o", "args=", "-p", String(pid)]))?.trim() ?? "";
  return { ppid: Number(match[1]), executable: match[2]!, args };
}

async function startedByVorteo(
  ask: (command: string, args: string[]) => Promise<string | null>,
  parent: number,
  daemonPid: number,
): Promise<boolean> {
  for (let depth = 0; parent > 1 && depth < ANCESTOR_LIMIT; depth++) {
    if (parent === daemonPid) return true;
    const info = await readProcess(ask, parent);
    if (!info) return false;
    if (/session-host-entrypoint|supervisor-entrypoint/.test(info.args)) return true;
    parent = info.ppid;
  }
  return false;
}

function describeCodexWriterProgram({ executable, args }: ProcessInfo): NativeSessionHolder {
  if (executable.includes("/ChatGPT.app/")) return { kind: "chatgpt_desktop" };
  if (executable.includes("/Codex.app/")) return { kind: "codex_desktop" };
  if (/[/\\]\.vscode[^/\\]*[/\\]extensions[/\\]|\/Visual Studio Code[^/]*\.app\//.test(executable))
    return { kind: "vscode_extension" };
  if (/[/\\]\.cursor[/\\]extensions[/\\]|\/Cursor\.app\//.test(executable))
    return { kind: "cursor_extension" };
  const program = path.basename(executable).slice(0, PROGRAM_NAME_LIMIT);
  const words = args.split(/\s+/);
  if (program === "codex") {
    if (words.includes("--managed-daemon") || executable.includes("/app-server-daemon/"))
      return { kind: "codex_daemon" };
    // Some app's server rather than an interactive session, wherever `-c` options put it.
    if (words.includes("app-server")) return { kind: "other", program: "codex app-server" };
    return { kind: "codex_cli" };
  }
  return { kind: "other", program };
}
