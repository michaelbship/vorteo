import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import type { NativeSessionHolder } from "../../native-session-busy.js";

// Codex refuses `thread/resume` with JSON-RPC -32600 and only this text when another process
// holds the thread's writer lock (`thread-writer-locks/<id>.lock`, flock'ed while loaded).
const WRITER_CONFLICT = /already has an active (?:writer|live local writer)/;
const LOOKUP_TIMEOUT_MS = 2_000;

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

type CommandRunner = (command: string, args: string[]) => Promise<string>;

const execFileAsync = promisify(execFile);
const runCommand: CommandRunner = async (command, args) =>
  (await execFileAsync(command, args, { timeout: LOOKUP_TIMEOUT_MS, encoding: "utf8" })).stdout;

/**
 * Names the program holding a Codex thread's writer lock, or null when none can be told: no
 * `lsof`, no holder, or a process that exited meanwhile. The lock file holds no owner, so this
 * asks the operating system which process has it open. Only the program's kind and executable
 * name leave this function, never its arguments.
 */
export async function findCodexThreadWriter(
  input: { codexHome: string; threadId: string },
  options: { run?: CommandRunner; daemonPid?: number } = {},
): Promise<NativeSessionHolder | null> {
  const run = options.run ?? runCommand;
  const daemonPid = options.daemonPid ?? process.pid;
  const lock = path.join(input.codexHome, "thread-writer-locks", `${input.threadId}.lock`);
  let pids: number[];
  try {
    pids = (await run("lsof", ["-t", "--", lock]))
      .split(/\s+/)
      .map(Number)
      .filter((pid) => Number.isInteger(pid) && pid > 0);
  } catch {
    return null;
  }
  for (const pid of pids) {
    const holder = await readProcess(run, pid);
    if (!holder) continue;
    // This daemon's own app-servers may sit under a session host rather than directly below it.
    let parent = holder.ppid;
    for (let depth = 0; parent > 1 && depth < 3; depth++) {
      if (parent === daemonPid) return { kind: "vorteo" };
      parent = (await readProcess(run, parent))?.ppid ?? 0;
    }
    return describeCodexWriterProgram(holder.args);
  }
  return null;
}

async function readProcess(
  run: CommandRunner,
  pid: number,
): Promise<{ ppid: number; args: string } | null> {
  try {
    const line = (await run("ps", ["-o", "ppid=,args=", "-p", String(pid)])).trim();
    const match = /^(\d+)\s+(.*)$/s.exec(line);
    return match ? { ppid: Number(match[1]), args: match[2]! } : null;
  } catch {
    return null;
  }
}

function describeCodexWriterProgram(commandLine: string): NativeSessionHolder {
  if (commandLine.includes("/ChatGPT.app/")) return { kind: "chatgpt_desktop" };
  if (commandLine.includes("/Codex.app/")) return { kind: "codex_desktop" };
  if (/[/\\]\.vscode[^/\\]*[/\\]extensions[/\\]|\/Visual Studio Code[^/]*\.app\//.test(commandLine))
    return { kind: "vscode_extension" };
  if (/[/\\]\.cursor[/\\]extensions[/\\]|\/Cursor\.app\//.test(commandLine))
    return { kind: "cursor_extension" };
  const [executable = "", ...args] = commandLine.split(/\s+/);
  const program = path.basename(executable);
  if (program === "codex") {
    if (args.includes("--managed-daemon") || commandLine.includes("/app-server-daemon/"))
      return { kind: "codex_daemon" };
    // Some other tool's app server; only an interactive `codex` is a terminal session.
    if (args[0] === "app-server") return { kind: "other", program: "codex app-server" };
    return { kind: "codex_cli" };
  }
  return { kind: "other", program };
}
