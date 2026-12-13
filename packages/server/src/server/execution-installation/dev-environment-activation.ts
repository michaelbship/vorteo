import { randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { writePrivateFileAtomic } from "../private-files.js";
import type { InstallationConfig } from "./config.js";
import {
  handoffLaunchBlocker,
  launchHandoff,
  HandoffOutcomeSchema,
  type DevEnvironmentHandoffPlan,
  type HandoffOutcome,
} from "./coordinator-handoff.js";
import { managedServices } from "./service-control.js";

const DISPATCH_WINDOW_MS = 30_000;
const HEALTH_TIMEOUT_MS = 120_000;
// The service-control command itself can run for two minutes before the health check begins.
const CHANGE_WINDOW_MS = DISPATCH_WINDOW_MS + 120_000 + HEALTH_TIMEOUT_MS + 30_000;
const LatestActivation = z.strictObject({ id: z.string().uuid(), started: z.number().int() });

interface ActivationOptions {
  conflict(): string | null;
  entrypoint?: string;
}

/** Only called by the authorized Dev lifecycle, after any durable cleanup state has been saved. */
export function createDevEnvironmentActivation(
  config: InstallationConfig,
  options: ActivationOptions,
) {
  const directory = path.join(config.stateDir, "dev-environment-activation");
  const latestFile = path.join(directory, "latest.json");

  let snapshot: { busy: boolean; detail?: string } = { busy: true };
  let changing = false;
  let observation: Promise<void> | undefined;

  async function observe() {
    const data = await readRecord(latestFile);
    if (data === undefined) return { busy: false };
    const latest = LatestActivation.parse(data);
    const saved = await readRecord(path.join(directory, latest.id, "outcome.json"));
    if (saved !== undefined) {
      const outcome = HandoffOutcomeSchema.parse(saved);
      if (outcome.id !== latest.id) throw new Error("The receipt names a different activation.");
      return { busy: false, detail: outcome.status === "succeeded" ? undefined : outcome.detail };
    }
    if (Date.now() - latest.started <= CHANGE_WINDOW_MS)
      return { busy: true, detail: "The coordinator is applying the selected Dev setting." };
    return {
      busy: false,
      detail:
        "The coordinator did not report activation. Retry the Dev setting from Installation settings.",
    };
  }

  async function updateSnapshot() {
    try {
      snapshot = await observe();
    } catch {
      snapshot = { busy: true, detail: "The saved Dev activation record could not be read." };
    } finally {
      observation = undefined;
    }
  }

  function refresh() {
    observation ??= updateSnapshot();
    return observation;
  }

  function busy() {
    if (!changing && snapshot.busy) void refresh();
    return changing || snapshot.busy;
  }
  void refresh();

  async function helperLaunch() {
    // This operation controls only the native coordinator, including when Docker is offline.
    const services = managedServices({ host: config.host, deployment: config.deployment });
    if (typeof services === "string") throw new Error(services);
    const helper = path.join(
      path.dirname(await realpath(options.entrypoint ?? process.argv[1]!)),
      "coordinator-handoff-main.js",
    );
    const launch = { services, helper, node: process.execPath };
    const blocker = handoffLaunchBlocker(launch);
    if (blocker) throw new Error(blocker);
    return launch;
  }

  async function check(expectedDevEnabled?: boolean) {
    await refresh();
    if (snapshot.busy) throw new Error(snapshot.detail ?? "Wait for the Dev activation to finish.");
    const launch = expectedDevEnabled === Boolean(config.container) ? null : await helperLaunch();
    const reason = options.conflict();
    if (reason) throw new Error(reason);
    return launch;
  }

  async function preflight(expectedDevEnabled?: boolean) {
    if (changing) throw new Error("A Dev environment activation is being prepared.");
    await check(expectedDevEnabled);
  }

  async function activate(expectedDevEnabled: boolean) {
    if (changing) throw new Error("A Dev environment activation is being prepared.");
    changing = true;
    try {
      const launch = await check(expectedDevEnabled);
      if (launch) await dispatch(expectedDevEnabled, launch);
    } finally {
      changing = false;
    }
  }

  async function dispatch(
    expectedDevEnabled: boolean,
    { services, helper, node }: Awaited<ReturnType<typeof helperLaunch>>,
  ) {
    const latest = { id: randomUUID(), started: Date.now() };
    const folder = path.join(directory, latest.id);
    const plan: DevEnvironmentHandoffPlan = {
      kind: "dev-environment",
      id: latest.id,
      services,
      health: {
        installationId: config.public.installationId,
        previousPid: process.pid,
        url: `http://127.0.0.1:${config.listenPort}/api/installation/health`,
        devEnabled: expectedDevEnabled,
      },
      dispatchBy: latest.started + DISPATCH_WINDOW_MS,
      timeoutMs: HEALTH_TIMEOUT_MS,
      outcomeFile: path.join(folder, "outcome.json"),
    };
    const failed = (error: Error) => {
      const outcome: HandoffOutcome = {
        id: latest.id,
        status: "failed",
        detail: error.message,
        finishedAt: new Date().toISOString(),
      };
      return writePrivateFileAtomic(plan.outcomeFile, JSON.stringify(outcome));
    };
    async function recordFailure(error: Error) {
      try {
        await failed(error);
      } catch {
        snapshot = { busy: true, detail: "The Dev activation could not save its failure receipt." };
      }
    }
    await writePrivateFileAtomic(latestFile, JSON.stringify(latest));
    snapshot = { busy: true, detail: "The coordinator is applying the selected Dev setting." };
    try {
      launchHandoff({
        node,
        helper,
        planFile: path.join(folder, "plan.json"),
        logFile: path.join(folder, "handoff.log"),
        plan,
        onError: recordFailure,
      });
    } catch (error) {
      await failed(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }

  return {
    busy,
    preflight,
    activate,
    detail: () => {
      busy();
      return snapshot.detail;
    },
  };
}

async function readRecord(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
