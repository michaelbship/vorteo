import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { HeavyBatchCapacity } from "./batch-runtime.js";
import type { LeanGateBootstrapOptions } from "../gate-bootstrap.js";

const exec = promisify(execFile);
const containerId = /^[a-f0-9]{64}$/u;
const runName = /^vorteo-factory-gate-[a-f0-9-]{36}$/u;

interface RunIdentity {
  engine: string;
  container: string;
  name: string;
}

interface NativeReservation {
  (): void;
  bind(run: RunIdentity): boolean;
  clear(container: string): Promise<void>;
}

/**
 * Load the shared queue from the verified installation runtime. The caller supplies the
 * install-owned scripts directory, never a project checkout or a guest-controlled path.
 */
export async function loadNativeHeavySlot(
  queueModule: URL,
  docker: NonNullable<LeanGateBootstrapOptions["docker"]>,
) {
  const queue: {
    tryReserveHeavyJob(): Promise<NativeReservation | null>;
    recoverNativeHeavyJob(inspect: (record: RunIdentity) => Promise<boolean>): Promise<void>;
  } = await import(queueModule.href);
  if (
    typeof queue.tryReserveHeavyJob !== "function" ||
    typeof queue.recoverNativeHeavyJob !== "function"
  ) {
    throw new Error("The installed heavy-job queue cannot reserve the native Factory gate slot.");
  }

  async function query(args: string[]) {
    if (docker.authorizeEffect && !(await docker.authorizeEffect())) {
      throw new Error("The native Factory gate executor is no longer authorized.");
    }
    const result = await exec(docker.dockerBinary, ["--host", `unix://${docker.socket}`, ...args], {
      env: { PATH: "/usr/bin:/bin", LANG: "C" },
      timeout: 30_000,
      maxBuffer: 16 * 1024,
    });
    return result.stdout.trim();
  }

  const engine = () => query(["info", "--format", "{{.ID}}"]);
  const listing = (id: string) =>
    query(["ps", "--all", "--no-trunc", "--filter", `id=${id}`, "--format", "{{.ID}} {{.Names}}"]);

  async function confirmStopped(run: RunIdentity, remove: boolean): Promise<boolean> {
    if (!containerId.test(run.container) || !runName.test(run.name) || !run.engine) return false;
    try {
      if ((await engine()) !== run.engine) return false;
      const current = await listing(run.container);
      if (current && (!remove || current !== `${run.container} ${run.name}`)) return false;
      if (current) await query(["rm", "--force", "--volumes", run.container]);
      return (await listing(run.container)) === "" && (await engine()) === run.engine;
    } catch {
      return false;
    }
  }

  let held: NativeReservation | null = null;
  let bound: RunIdentity | null = null;
  let acquiring = false;
  const recover = () => queue.recoverNativeHeavyJob((run) => confirmStopped(run, true));
  const tryReserveLocal: HeavyBatchCapacity["tryReserveLocal"] = async () => {
    if (acquiring || held) return null;
    acquiring = true;
    try {
      if (docker.authorizeEffect && !(await docker.authorizeEffect())) return null;
      await recover();
      held = await queue.tryReserveHeavyJob();
      const reservation = held;
      if (!reservation) return null;
      return () => {
        if (held !== reservation) return;
        try {
          reservation();
        } finally {
          held = null;
          bound = null;
        }
      };
    } finally {
      acquiring = false;
    }
  };

  return {
    recover,
    tryReserveLocal,
    trackContainer: {
      async bind(container: string, name: string) {
        const reservation = held;
        if (!reservation || !containerId.test(container) || !runName.test(name)) return false;
        const engineId = await engine();
        const run = { container, name, engine: engineId };
        if (
          !engineId ||
          (await listing(container)) !== `${container} ${name}` ||
          (await engine()) !== engineId ||
          held !== reservation ||
          !reservation.bind(run)
        )
          return false;
        bound = run;
        return true;
      },
      async clear(container: string) {
        const run = bound;
        if (!run || run.container !== container || !(await confirmStopped(run, false)))
          return false;
        await held?.clear(container);
        bound = null;
        return true;
      },
    },
  };
}
