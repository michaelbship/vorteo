import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { InstallationConfig } from "./config.js";
import {
  readOptionalPrivateBootstrapConfiguration,
  readPrivateBootstrapConfiguration,
} from "./coordinator-bootstrap-private-configuration.js";
import { DevEnvironmentConflict, type DevContainerTarget } from "./dev-environment-state.js";

type Engine = Pick<DevContainerTarget, "docker" | "socket">;
export type DevDockerCommand = (engine: Engine, args: string[]) => Promise<string>;
const idPattern = /^[a-f0-9]{64}$/;
const imagePattern = /^sha256:[a-f0-9]{64}$/;
const setupSchema = z.object({
  configurationFile: z.string(),
  docker: z.string().startsWith("/"),
  socket: z.string().startsWith("/"),
  containerId: z.string().regex(idPattern),
});
const inspectSchema = z.object({
  Id: z.string().regex(idPattern),
  State: z.object({ Running: z.boolean() }),
});

export const devDockerCommand: DevDockerCommand = async (engine, args) => {
  // Never follow DOCKER_HOST, contexts from the shell, or a remote daemon.
  if (!path.isAbsolute(engine.docker) || !path.isAbsolute(engine.socket))
    throw new DevEnvironmentConflict("Docker requires an identified local engine.");
  try {
    const result = await promisify(execFile)(
      engine.docker,
      ["--host", "unix://" + engine.socket, ...args],
      { timeout: 120_000, maxBuffer: 131072, env: { PATH: "/usr/bin:/bin", HOME: os.homedir() } },
    );
    return result.stdout.trim();
  } catch {
    throw new DevEnvironmentConflict(
      "The local Docker operation did not complete. Check Docker availability and retry.",
    );
  }
};

function admittedSetupFile(config: InstallationConfig, configFile: string) {
  const candidate = path.join(path.dirname(configFile), "coordinator-bootstrap-runner.json");
  const raw = readOptionalPrivateBootstrapConfiguration(candidate, process.getuid!());
  if (raw === undefined) return undefined;
  const runner = z
    .object({ daemonId: z.string(), admissionSetupFile: z.string().startsWith("/") })
    .parse(raw);
  const host = config.public.environments.find((environment) => environment.kind === "host");
  if (runner.daemonId !== host?.serverId)
    throw new DevEnvironmentConflict("The protected runner belongs to another Host.");
  return runner.admissionSetupFile;
}

async function selectEngine(
  config: InstallationConfig,
  configFile: string,
  setupFile?: string,
): Promise<Engine & { containerId?: string }> {
  const restart = config.container?.engineRestart;
  const gate = config.container?.factoryGate;
  const declared = restart
    ? { docker: restart.docker, socket: restart.socket, containerId: restart.containers.dev }
    : undefined;
  const gateId = gate && { docker: gate.docker, socket: gate.socket, containerId: gate.container };
  let setup;
  const admitted = setupFile ?? admittedSetupFile(config, configFile);
  if (admitted) {
    setup = setupSchema.parse(readPrivateBootstrapConfiguration(admitted, process.getuid!()));
    if (setup.configurationFile !== configFile)
      throw new DevEnvironmentConflict("The Docker admission belongs to another installation.");
  }
  const pins = [setup, declared, gateId].filter((row) => row != null);
  const first = pins[0];
  if (first) {
    if (
      pins.some(
        (row) =>
          row.containerId !== first.containerId ||
          row.socket !== first.socket ||
          row.docker !== first.docker,
      )
    )
      throw new DevEnvironmentConflict(
        "The installation records disagree on the managed Dev container.",
      );
    return first;
  }
  const root = config.deployment?.installRoot;
  if (!root) throw new DevEnvironmentConflict("This installation has no managed Docker identity.");
  const journal = z
    .object({
      plan: z.object({
        paths: z.object({ coordinatorConfig: z.string() }),
        executables: z.object({ docker: z.string().startsWith("/") }),
      }),
    })
    .parse(
      readPrivateBootstrapConfiguration(
        path.join(root, "state", "install.json"),
        process.getuid!(),
      ),
    );
  if (journal.plan.paths.coordinatorConfig !== configFile)
    throw new DevEnvironmentConflict("The installer record belongs to another installation.");
  const candidates = ["/var/run/docker.sock", path.join(os.homedir(), ".docker/run/docker.sock")];
  const sockets = await Promise.all(
    candidates.map(async (candidate) =>
      (await stat(candidate).catch(() => undefined))?.isSocket() ? candidate : undefined,
    ),
  );
  const socket = sockets.find(Boolean);
  if (!socket)
    throw new DevEnvironmentConflict("The local Docker engine is offline. Start Docker and retry.");
  return {
    docker: journal.plan.executables.docker,
    socket,
    containerId: config.containerSourceUpdates?.containerId,
  };
}

function validIdList(value: string) {
  const ids = value.split(/\s+/).filter(Boolean);
  if (!ids.every((id) => idPattern.test(id)))
    throw new DevEnvironmentConflict("Docker returned an invalid container identity.");
  return ids;
}

function assertSavedIdentity(
  saved: DevContainerTarget | undefined,
  engine: Engine & { containerId?: string },
) {
  if (
    saved &&
    ((engine.containerId && saved.containerId !== engine.containerId) ||
      engine.socket !== saved.socket ||
      engine.docker !== saved.docker)
  )
    throw new DevEnvironmentConflict("Docker admission changed. No container was selected.");
}

export async function identifyDevContainer(
  config: InstallationConfig,
  configFile: string,
  setupFile: string | undefined,
  saved: DevContainerTarget | undefined,
  run: DevDockerCommand,
) {
  const engine = await selectEngine(config, configFile, setupFile);
  const pin = saved?.containerId ?? engine.containerId;
  assertSavedIdentity(saved, engine);
  const dir = config.deployment?.containerDirectory;
  const docker = engine.docker,
    socket = engine.socket;
  if (!dir && !pin)
    throw new DevEnvironmentConflict(
      "No immutable container or managed Compose deployment was identified.",
    );
  const selectors = dir
    ? [
        "--filter",
        "label=com.docker.compose.service=paseo",
        "--filter",
        "label=com.docker.compose.project.working_dir=" + (await realpath(dir)),
      ]
    : [];
  const list = validIdList(
    await run(engine, ["container", "ls", "-aq", "--no-trunc", ...selectors]),
  );
  if (pin && !dir) return list.includes(pin) ? { docker, socket, containerId: pin } : null;
  if (list.length > 1 || (pin && list.length && pin !== list[0]))
    throw new DevEnvironmentConflict(
      "The managed Dev container changed. Refusing to use a replacement container.",
    );
  if (!list.length && pin) {
    const exact = validIdList(
      await run(engine, ["container", "ls", "-aq", "--no-trunc", "--filter", "id=" + pin]),
    );
    if (exact.includes(pin))
      throw new DevEnvironmentConflict(
        "The registered Dev container no longer matches its Compose deployment.",
      );
  }
  if (!list[0]) return null;
  return { docker, socket, containerId: list[0] };
}

export async function devContainerRunning(
  target: DevContainerTarget,
  run: DevDockerCommand,
): Promise<boolean> {
  const response = await run(target, [
    "container",
    "inspect",
    "--format",
    '{"Id":{{json .Id}},"State":{"Running":{{json .State.Running}}}}',
    target.containerId,
  ]);
  const facts = inspectSchema.parse(JSON.parse(response));
  if (facts.Id !== target.containerId)
    throw new DevEnvironmentConflict("Docker returned a different Dev container.");
  return facts.State.Running;
}

/** Preserve the writable layer and image configuration. Bind mounts and named/anonymous volumes
 * survive plain rm. The unique local tag makes a completed commit recoverable after a lost reply. */
export async function preserveDevLayer(target: DevContainerTarget, run: DevDockerCommand) {
  const tag = "vorteo-dev-recovery:" + target.containerId;
  // Reconciling a lost reply by re-committing, from the still-stopped same container, never trusts a tag another process could have repointed.
  const image = await run(target, ["container", "commit", target.containerId, tag]);
  if (!imagePattern.test(image))
    throw new DevEnvironmentConflict(
      "Docker did not confirm a recovery image for the Dev writable layer.",
    );
  return image;
}
