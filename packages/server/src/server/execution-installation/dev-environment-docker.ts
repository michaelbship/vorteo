import { execFile, spawn } from "node:child_process";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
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
const mountSchema = z.object({
  Type: z.string().optional(),
  Source: z.string().optional(),
  Destination: z.string().optional(),
});
const replacementInspectSchema = z.object({
  Id: z.string().regex(idPattern),
  Labels: z.record(z.string(), z.string()).nullable().optional(),
  Mounts: z.array(mountSchema).nullable().optional(),
});

export async function resolveDockerHostPath(source: string): Promise<string | undefined> {
  const candidates = source.startsWith("/host_mnt/")
    ? [source, source.slice("/host_mnt".length)]
    : [source];
  for (const candidate of candidates) {
    try {
      const st = await lstat(candidate);
      if (st.isDirectory() && !st.isSymbolicLink()) return candidate;
    } catch {
      // Try next candidate
    }
  }
  return undefined;
}

export async function readRegularFileTrimmed(filePath: string): Promise<string | undefined> {
  try {
    const st = await lstat(filePath);
    if (!st.isFile() || st.isSymbolicLink()) return undefined;
    return (await readFile(filePath, "utf8")).trim();
  } catch {
    return undefined;
  }
}

function isComposeOneOff(labels: Record<string, string>): boolean {
  return labels["com.docker.compose.oneoff"]?.toLowerCase() === "true";
}

function safeParseReplacementInspect(raw: string) {
  try {
    return replacementInspectSchema.safeParse(JSON.parse(raw));
  } catch {
    return { success: false as const };
  }
}

async function containerMatchesAdoptedReplacement(input: {
  engine: Engine;
  candidateId: string;
  expectedServerId: string;
  run: DevDockerCommand;
}): Promise<boolean> {
  let rawInspect: string;
  try {
    rawInspect = await input.run(input.engine, [
      "container",
      "inspect",
      "--format",
      '{"Id":{{json .Id}},"Labels":{{json .Config.Labels}},"Mounts":{{json .Mounts}}}',
      input.candidateId,
    ]);
  } catch (error) {
    if (error instanceof DevEnvironmentConflict) throw error;
    throw new DevEnvironmentConflict(
      "Could not inspect a candidate Docker container to verify Dev container removal. Check Docker and retry.",
    );
  }
  const parsed = safeParseReplacementInspect(rawInspect);
  if (!parsed.success || parsed.data.Id !== input.candidateId) {
    throw new DevEnvironmentConflict(
      "Docker returned unreadable metadata while checking for a replacement Dev container.",
    );
  }
  const labels = parsed.data.Labels ?? {};
  if (isComposeOneOff(labels)) return false;
  for (const mount of parsed.data.Mounts ?? []) {
    if (mount.Type !== "bind" || !mount.Source) continue;
    if (mount.Destination !== "/home/paseo" && mount.Destination !== "/home/paseo/.paseo") continue;
    const hostPath = await resolveDockerHostPath(mount.Source);
    if (!hostPath) continue;
    const serverIdPath =
      mount.Destination === "/home/paseo/.paseo"
        ? path.join(hostPath, "server-id")
        : path.join(hostPath, ".paseo", "server-id");
    const diskServerId = await readRegularFileTrimmed(serverIdPath);
    if (diskServerId === input.expectedServerId) return true;
  }
  return false;
}

async function assertNoAdoptedReplacementPresent(input: {
  config: InstallationConfig;
  engine: Engine;
  candidates: readonly string[];
  run: DevDockerCommand;
}): Promise<void> {
  const expectedServerId = input.config.public.environments.find(
    (environment) => environment.kind === "container",
  )?.serverId;
  if (!expectedServerId) return;
  for (const candidateId of input.candidates) {
    const matches = await containerMatchesAdoptedReplacement({
      engine: input.engine,
      candidateId,
      expectedServerId,
      run: input.run,
    });
    if (matches) {
      throw new DevEnvironmentConflict(
        "The registered Dev container was replaced by another container matching this installation. Stop or reconcile it in Docker before removing.",
      );
    }
  }
}

async function hasMatchingHomeBindMount(
  mounts: Array<z.infer<typeof mountSchema>>,
  resolvedHome: string,
): Promise<boolean> {
  for (const mount of mounts) {
    if (mount.Type !== "bind" || mount.Destination !== "/home/paseo" || !mount.Source) continue;
    const hostPath = await resolveDockerHostPath(mount.Source);
    if (!hostPath) continue;
    const resolvedMount = await realpath(hostPath).catch(() => undefined);
    if (resolvedMount === resolvedHome) return true;
  }
  return false;
}

async function isVerifiedComposeReplacement(input: {
  config: InstallationConfig;
  dir: string;
  engine: Engine;
  oldPin: string;
  candidateId: string;
  run: DevDockerCommand;
}): Promise<boolean> {
  const expectedServerId = input.config.public.environments.find(
    (environment) => environment.kind === "container",
  )?.serverId;
  const resolvedDir = await realpath(input.dir).catch(() => undefined);
  if (!expectedServerId || !resolvedDir) return false;
  const expectedHome =
    input.config.deployment?.containerHome ?? path.join(resolvedDir, "data", "home");
  const resolvedHome = await realpath(expectedHome).catch(() => undefined);
  if (!resolvedHome) return false;
  const diskServerId = await readRegularFileTrimmed(path.join(resolvedHome, ".paseo", "server-id"));
  if (diskServerId !== expectedServerId) return false;

  const existingOld = validIdList(
    await input.run(input.engine, [
      "container",
      "ls",
      "-aq",
      "--no-trunc",
      "--filter",
      "id=" + input.oldPin,
    ]),
  );
  if (existingOld.includes(input.oldPin)) return false;

  const rawInspect = await input.run(input.engine, [
    "container",
    "inspect",
    "--format",
    '{"Id":{{json .Id}},"Labels":{{json .Config.Labels}},"Mounts":{{json .Mounts}}}',
    input.candidateId,
  ]);
  const parsed = safeParseReplacementInspect(rawInspect);
  if (!parsed.success || parsed.data.Id !== input.candidateId) return false;
  const labels = parsed.data.Labels ?? {};
  const labelsMatch =
    !isComposeOneOff(labels) &&
    labels["com.docker.compose.service"] === "paseo" &&
    labels["com.docker.compose.project.working_dir"] === resolvedDir;
  if (!labelsMatch) return false;
  return hasMatchingHomeBindMount(parsed.data.Mounts ?? [], resolvedHome);
}

export const devDockerCommand: DevDockerCommand = async (engine, args) => {
  // Never follow DOCKER_HOST, contexts from the shell, or a remote daemon.
  if (!path.isAbsolute(engine.docker) || !path.isAbsolute(engine.socket))
    throw new DevEnvironmentConflict("Docker requires an identified local engine.");
  // Large writable layers can take hours to compress and unpack. Keep short deadlines for
  // ordinary engine calls and require Docker's immutable image ID before removal.
  const savingImage = args[0] === "container" && args[1] === "commit";
  try {
    const result = await promisify(execFile)(
      engine.docker,
      ["--host", "unix://" + engine.socket, ...args],
      {
        timeout: savingImage ? 6 * 60 * 60_000 : 120_000,
        maxBuffer: 131072,
        env: { PATH: "/usr/bin:/bin", HOME: os.homedir() },
      },
    );
    return result.stdout.trim();
  } catch {
    if (savingImage) {
      throw new DevEnvironmentConflict(
        "Docker did not confirm the recovery image. The container was kept. Check Docker and available disk space before retrying.",
      );
    }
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

function loadVerifiedAdmittedSetup(input: {
  config: InstallationConfig;
  configFile: string;
  setupFile?: string;
  configPin?: Engine & { containerId: string };
}) {
  const admitted = input.setupFile ?? admittedSetupFile(input.config, input.configFile);
  if (!admitted) return undefined;
  const setup = setupSchema.parse(readPrivateBootstrapConfiguration(admitted, process.getuid!()));
  if (setup.configurationFile === input.configFile) return setup;
  const matchesAdoptedConfigPin =
    input.setupFile === undefined &&
    input.configPin !== undefined &&
    setup.containerId === input.configPin.containerId &&
    setup.socket === input.configPin.socket &&
    setup.docker === input.configPin.docker;
  if (!matchesAdoptedConfigPin) {
    throw new DevEnvironmentConflict("The Docker admission belongs to another installation.");
  }
  return setup;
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
  const setup = loadVerifiedAdmittedSetup({
    config,
    configFile,
    setupFile,
    configPin: declared ?? gateId,
  });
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

async function assertSavedIdentity(
  config: InstallationConfig,
  saved: DevContainerTarget | undefined,
  engine: Engine & { containerId?: string },
  run: DevDockerCommand,
) {
  if (!saved) return;
  if (engine.socket !== saved.socket || engine.docker !== saved.docker) {
    throw new DevEnvironmentConflict("Docker admission changed. No container was selected.");
  }
  if (engine.containerId && saved.containerId !== engine.containerId) {
    const dir = config.deployment?.containerDirectory;
    if (!dir) {
      throw new DevEnvironmentConflict("Docker admission changed. No container was selected.");
    }
    const existingSaved = validIdList(
      await run(engine, [
        "container",
        "ls",
        "-aq",
        "--no-trunc",
        "--filter",
        "id=" + saved.containerId,
      ]),
    );
    if (!existingSaved.includes(saved.containerId)) {
      const existingOld = validIdList(
        await run(engine, [
          "container",
          "ls",
          "-aq",
          "--no-trunc",
          "--filter",
          "id=" + engine.containerId,
        ]),
      );
      if (!existingOld.includes(engine.containerId)) return;
    }
    const verified = await isVerifiedComposeReplacement({
      config,
      dir,
      engine,
      oldPin: engine.containerId,
      candidateId: saved.containerId,
      run,
    });
    if (!verified) {
      throw new DevEnvironmentConflict("Docker admission changed. No container was selected.");
    }
  }
}

async function resolvePinnedComposeMatch(input: {
  config: InstallationConfig;
  dir?: string;
  engine: Engine & { containerId?: string };
  saved: DevContainerTarget | undefined;
  pin: string;
  candidateId: string;
  allowComposeReplacement: boolean;
  run: DevDockerCommand;
}): Promise<DevContainerTarget> {
  if (input.pin === input.candidateId) {
    return {
      docker: input.engine.docker,
      socket: input.engine.socket,
      containerId: input.candidateId,
    };
  }
  const verified =
    input.allowComposeReplacement &&
    input.dir !== undefined &&
    (await isVerifiedComposeReplacement({
      config: input.config,
      dir: input.dir,
      engine: input.engine,
      oldPin: input.pin,
      candidateId: input.candidateId,
      run: input.run,
    }));
  if (!verified) {
    throw new DevEnvironmentConflict(
      "The managed Dev container changed. Refusing to use a replacement container.",
    );
  }
  return {
    docker: input.engine.docker,
    socket: input.engine.socket,
    containerId: input.candidateId,
  };
}

export async function identifyDevContainer(
  config: InstallationConfig,
  configFile: string,
  setupFile: string | undefined,
  saved: DevContainerTarget | undefined,
  run: DevDockerCommand,
  options?: { allowComposeReplacement?: boolean },
) {
  const engine = await selectEngine(config, configFile, setupFile);
  const pin = saved?.containerId ?? engine.containerId;
  await assertSavedIdentity(config, saved, engine, run);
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
  if (pin && !dir) {
    if (list.includes(pin)) return { docker, socket, containerId: pin };
    await assertNoAdoptedReplacementPresent({ config, engine, candidates: list, run });
    return null;
  }
  if (list.length > 1) {
    throw new DevEnvironmentConflict(
      "The managed Dev container changed. Refusing to use a replacement container.",
    );
  }
  if (pin && list.length === 1) {
    return resolvePinnedComposeMatch({
      config,
      dir,
      engine,
      saved,
      pin,
      candidateId: list[0]!,
      allowComposeReplacement: options?.allowComposeReplacement === true,
      run,
    });
  }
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

/** True when the identified local engine is Docker Desktop, the only engine Vorteo will quit. */
export async function isDockerDesktopEngine(
  engine: Engine,
  run: DevDockerCommand,
): Promise<boolean> {
  const engineOs = await run(engine, ["info", "--format", "{{.OperatingSystem}}"]);
  return engineOs.trim() === "Docker Desktop";
}

/** Number of containers still running on the identified local engine. */
export async function countRunningContainers(
  engine: Engine,
  run: DevDockerCommand,
): Promise<number> {
  const ids = await run(engine, ["ps", "--quiet", "--no-trunc"]);
  return ids.split("\n").filter((line) => line.trim().length > 0).length;
}

/** How a quit request ended: the engine is gone, or it had not settled when Vorteo stopped waiting. */
export type DockerQuitResult = "quit" | "shutting-down";

interface ExecFailure {
  stderr?: unknown;
  killed?: boolean;
}

/**
 * Asks Docker Desktop on macOS to quit. Docker's own `docker desktop stop` goes first because it
 * needs no macOS Automation permission, which a background service may not be granted; the
 * AppleScript quit request is used only when that subcommand does not exist.
 *
 * The result comes from the engine, not from the command: the engine is polled for a bounded
 * time. An engine that refuses connections is quit. One that still answers, or hangs, when the
 * wait ends is reported as still shutting down if the quit was requested, and as a failure only
 * when the request itself was refused.
 */
export async function quitDockerDesktop(
  engine: Engine,
  options: { settleMs?: number; pollMs?: number } = {},
): Promise<DockerQuitResult> {
  if (process.platform !== "darwin")
    throw new DevEnvironmentConflict("Vorteo can only quit Docker Desktop on macOS.");
  const env = { PATH: "/usr/bin:/bin", HOME: os.homedir() };
  const engineState = async (): Promise<"answering" | "gone" | "hung"> => {
    try {
      await promisify(execFile)(engine.docker, ["--host", "unix://" + engine.socket, "version"], {
        timeout: 5_000,
        env,
      });
      return "answering";
    } catch (error) {
      return (error as ExecFailure).killed ? "hung" : "gone";
    }
  };
  let requested = true;
  try {
    await promisify(execFile)(engine.docker, ["desktop", "stop"], { timeout: 60_000, env });
  } catch (error) {
    const failure = error as ExecFailure;
    const stderr = String(failure.stderr ?? "");
    if (/is not a docker command|unknown command|unknown shorthand/i.test(stderr)) {
      try {
        await promisify(execFile)(
          "/usr/bin/osascript",
          ["-e", 'tell application id "com.docker.docker" to quit'],
          { timeout: 30_000 },
        );
      } catch {
        requested = false;
      }
    } else if (!failure.killed) {
      // The command answered with an error; a timeout means the stop is still under way.
      requested = false;
    }
  }
  const deadline = Date.now() + (options.settleMs ?? 45_000);
  for (;;) {
    if ((await engineState()) === "gone") return "quit";
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 2_000));
  }
  if (requested) return "shutting-down";
  throw new DevEnvironmentConflict(
    "Docker Desktop did not quit. Quit it from its menu bar icon instead.",
  );
}

/** Extracts a tar archive, given on standard input, into a directory of a container. */
export type DevDockerArchiveIn = (
  engine: Engine,
  containerId: string,
  destinationDir: string,
  archive: Buffer,
) => Promise<void>;

/**
 * `docker cp - <container>:<dir>`. Unlike copying a Host file, which arrives owned by the Host
 * user's numeric id, an archive keeps the owner and mode its entries declare.
 */
export const devDockerArchiveIn: DevDockerArchiveIn = (
  engine,
  containerId,
  destinationDir,
  archive,
) => {
  if (!path.isAbsolute(engine.docker) || !path.isAbsolute(engine.socket))
    return Promise.reject(
      new DevEnvironmentConflict("Docker requires an identified local engine."),
    );
  return new Promise((resolve, reject) => {
    const failed = () =>
      reject(
        new DevEnvironmentConflict(
          "The local Docker operation did not complete. Check Docker availability and retry.",
        ),
      );
    const child = spawn(
      engine.docker,
      ["--host", "unix://" + engine.socket, "cp", "-", `${containerId}:${destinationDir}`],
      { env: { PATH: "/usr/bin:/bin", HOME: os.homedir() }, stdio: ["pipe", "ignore", "ignore"] },
    );
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.on("error", () => {
      clearTimeout(timer);
      failed();
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else failed();
    });
    child.stdin.on("error", () => {});
    child.stdin.end(archive);
  });
};
