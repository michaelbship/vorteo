import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const SCRIPT = path.resolve(process.cwd(), "../../scripts/heavy-job.mjs");

/** The worker daemon's heavy-job queue folder (set in e2e-worker.ts). */
export function heavyQueueDir(): string {
  const home = process.env.E2E_PASEO_HOME;
  if (!home) throw new Error("E2E_PASEO_HOME is not set");
  return path.join(home, "heavy-jobs");
}

/** Labels in the queue's status file, by state, or null before the file exists. */
export function heavyQueueLabels(): { running: string[]; waiting: string[] } | null {
  const file = path.join(heavyQueueDir(), "heavy-job-status.v1");
  if (!existsSync(file)) return null;
  const status = JSON.parse(readFileSync(file, "utf8")) as {
    jobs: { label: string; state: string }[];
  };
  return {
    running: status.jobs.filter((job) => job.state === "running").map((job) => job.label),
    waiting: status.jobs.filter((job) => job.state !== "running").map((job) => job.label),
  };
}

/**
 * Writes a status file with one running job held by this test process, for checks that need the
 * Build queue card present but not a real queue. Stopping it leaves the queue empty.
 */
export function showRunningHeavyJob(input: { label: string; agentId: string }): {
  stop(): Promise<void>;
} {
  mkdirSync(heavyQueueDir(), { recursive: true });
  const file = path.join(heavyQueueDir(), "heavy-job-status.v1");
  const processStart = execFileSync("ps", ["-o", "lstart=", "-p", String(process.pid)], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", TZ: "UTC0" },
  }).trim();
  const processNamespace =
    process.platform === "linux" ? readlinkSync("/proc/self/ns/pid") : undefined;
  const write = (jobs: object[]) => {
    writeFileSync(
      `${file}.tmp`,
      JSON.stringify({
        version: 1,
        kind: "slot",
        observedAt: Date.now(),
        processIdentityVersion: 1,
        processNamespace,
        jobs,
      }),
    );
    renameSync(`${file}.tmp`, file);
  };
  write([
    {
      id: "card-layout",
      label: input.label,
      state: "running",
      startedAt: Date.now(),
      pid: process.pid,
      processStart,
      agentId: input.agentId,
    },
  ]);
  return {
    async stop() {
      rmSync(file, { force: true });
    },
  };
}

/**
 * Queues a real job through scripts/heavy-job.mjs in the worker daemon's queue folder, as a
 * thread's shell would, so the Build queue card reads exactly what the script writes.
 */
export function startHeavyJob(input: { label: string; agentId?: string }): {
  stop(): Promise<void>;
} {
  const child: ChildProcess = spawn(
    process.execPath,
    [SCRIPT, "run", "--label", input.label, "--", "sleep", "600"],
    {
      env: {
        ...process.env,
        VORTEO_HEAVY_QUEUE_DIR: heavyQueueDir(),
        VORTEO_BUILDS_GATE_MARKER: path.join(heavyQueueDir(), "no-builds-gate.json"),
        VORTEO_HEAVY_POLL_MS: "200",
        // A job started outside any thread has no PASEO_AGENT_ID.
        PASEO_AGENT_ID: input.agentId ?? "",
      },
      stdio: "ignore",
    },
  );
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  return {
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      await exited;
    },
  };
}
