import { execFile } from "node:child_process";
import { open, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { z } from "zod";
import { writeJsonFileAtomic } from "../../atomic-file.js";
import { createSystemManagedProcessTable } from "../../managed-processes/managed-processes.js";
import { buildStringCommandShellInvocation } from "../../../utils/string-command-shell.js";
import { createProcessSpawner, OUTPUT_TAIL_BYTES } from "../../factory/lean/delivery/adapters.js";
import { createExternalProcessEnv } from "../../paseo-env.js";
import type { RunDriver, StepToCheck, StepToStart } from "../engine/driver.js";
import type { StepLink, Ticket } from "../record/moves.js";
import type { RunRecordStore } from "../record/store.js";

interface CheckOptions {
  stepDirectory: RunRecordStore["stepDirectory"];
  report: Pick<RunDriver, "finish" | "trouble">;
  schedule?: (delayMs: number, expire: () => void) => () => void;
}

function scheduleTimeout(delayMs: number, expire: () => void) {
  const timer = setTimeout(expire, delayMs);
  return () => clearTimeout(timer);
}

function checkEnvironment({ run, given }: StepToStart) {
  const { PATH, HOME, SHELL, USER, LANG, TMPDIR, SystemRoot, TEMP } = process.env;
  const env = createExternalProcessEnv({
    PATH,
    HOME,
    SHELL,
    USER,
    LANG,
    TMPDIR,
    SystemRoot,
    TEMP,
    VORTEO_RUN_ID: run.runId,
  });
  for (const [name, value] of Object.entries(given.values)) {
    env[`VORTEO_VALUE_${name.toUpperCase()}`] = Array.isArray(value) ? value.join("\n") : value;
  }
  return env;
}

// Factory's output.tail replaces the log. A check keeps the whole attachment.
async function readSummary(path: string) {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const position = Math.max(0, size - OUTPUT_TAIL_BYTES);
    const { buffer, bytesRead } = await file.read({ position, length: size - position });
    return buffer.toString("utf8", 0, bytesRead).slice(-4000);
  } finally {
    await file.close();
  }
}

async function killGroup(pid: number) {
  if (process.platform === "win32") {
    await promisify(execFile)("taskkill.exe", ["/PID", String(pid), "/T", "/F"]);
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
  }
}

const processTable = createSystemManagedProcessTable();
const identity = z.object({
  pid: z.number().int().min(2).max(2147483647),
  startedAt: z.string().min(1),
});

async function saveIdentity(pid: number, path: string) {
  if (process.platform === "win32") return;
  const current = await processTable.inspect(pid);
  if (current.status === "error") throw current.error;
  if (current.status === "not-found") return;
  const { startedAt } = current.snapshot;
  if (!startedAt) throw new Error("Could not identify the check process.");
  await writeJsonFileAtomic(path, { pid, startedAt });
}

async function reclaim(path: string) {
  // Windows has no POSIX group identity. Rerun there without signalling an old PID.
  if (process.platform === "win32") return;
  let saved;
  try {
    saved = identity.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  const current = await processTable.inspect(saved.pid);
  if (current.status === "error") throw current.error;
  if (current.status === "alive" && current.snapshot.startedAt === saved.startedAt) {
    await killGroup(saved.pid);
  }
  await rm(path, { force: true });
}

function ticketKey(runId: string, { place, try: round, attempt }: Ticket) {
  return JSON.stringify([runId, place, round, attempt]);
}

export function createCheckRunner({
  stepDirectory,
  report,
  schedule = scheduleTimeout,
}: CheckOptions) {
  const spawner = createProcessSpawner();
  let closed = false;
  const running = new Map<string, () => Promise<void>>();

  function start(input: StepToStart): StepLink {
    const { run, ticket, step } = input;
    const { doer } = step;
    if (doer.by !== "command" || doer.command.kind !== "check") {
      throw new TypeError("Expected a check command.");
    }
    const { runId } = run;
    const key = ticketKey(runId, ticket);
    const link: StepLink = { kind: "command" };
    if (closed || running.has(key)) return link;

    const command = doer.command.text;
    const directory = stepDirectory(runId, ticket);
    const outputPath = join(directory, "output.log");
    const processPath = join(directory, "process.json");
    type Interruption = "stopped" | "timed out";
    let interrupt!: (reason: Interruption) => void;
    const interrupted = new Promise<Interruption>((resolve) => {
      interrupt = resolve;
    });
    let stopped = false;

    async function runCheck(): Promise<"passed" | "failed" | Interruption> {
      // Recovery can also replay a start if the daemon died before recording the link.
      await reclaim(processPath);
      if (stopped) return "stopped";
      const env = checkEnvironment(input);
      const invocation =
        process.platform === "win32"
          ? buildStringCommandShellInvocation({ command })
          : { shell: env.SHELL || "/bin/sh", args: ["-c", command] };
      const child = await spawner.spawn({
        file: invocation.shell,
        args: invocation.args,
        cwd: run.directory,
        env,
        outputPath,
      });
      // Start observing exit before inspecting the PID. A short check may already be done.
      const finished = Promise.race([child.exited, interrupted]);
      const cancel = schedule((step.timeLimitMinutes ?? 30) * 60_000, () => interrupt("timed out"));
      try {
        await saveIdentity(child.pid, processPath);
      } catch (error) {
        cancel();
        await killGroup(child.pid);
        await child.exited;
        throw error;
      }
      const exit = await finished;
      cancel();
      if (typeof exit === "string") {
        await killGroup(child.pid);
        await child.exited;
      }
      await rm(processPath, { force: true });
      if (typeof exit === "string") return exit;
      return exit.code === 0 ? "passed" : "failed";
    }

    // Heavy checks can reserve a slot around runCheck, releasing it before reporting.
    const execution = runCheck();
    running.set(key, async () => {
      stopped = true;
      interrupt("stopped");
      await execution;
    });

    async function complete() {
      let outcome: Awaited<typeof execution>;
      let summary: string;
      try {
        outcome = await execution;
        if (stopped || outcome === "stopped") return;
        summary = await readSummary(outputPath);
      } catch (error) {
        outcome = "failed";
        summary = error instanceof Error ? error.message : String(error);
      }
      if (stopped) return;
      if (outcome === "passed") {
        const result = { summary, values: {}, commit: null, attachments: ["output.log"] };
        await report.finish(runId, { ticket, outcome, result });
      } else {
        await report.trouble(runId, ticket, outcome, summary, ["output.log"]);
      }
    }

    void complete()
      .catch((error) => process.emitWarning(String(error)))
      .finally(() => running.delete(key));
    return link;
  }

  async function stop(ticket: Ticket, runId: string): Promise<void> {
    await running.get(ticketKey(runId, ticket))?.();
  }

  async function check(input: StepToCheck & Pick<StepToStart, "given">): Promise<void> {
    start(input);
  }

  async function close(): Promise<void> {
    closed = true;
    await Promise.all([...running.values()].map((cancel) => cancel()));
  }

  return { start, check, stop, close };
}
