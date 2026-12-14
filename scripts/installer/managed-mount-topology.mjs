import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { readContainerInventory, run, within, writeJson } from "./primitives.mjs";

export const MANAGED_MOUNT_TOPOLOGY_FILE = "managed-mount-topology.json";
const fullId = /^[a-f0-9]{64}$/u;

function requireComplete(condition) {
  if (!condition) throw new Error("Managed Dev mount topology is incomplete or changed.");
}

function mountEvidence(row, managedProject) {
  const mounts = row.mounts.map((mount) => {
    const { type, source, name, destination, readWrite, propagation, mode } = mount;
    let sourceIdentity = null;
    if (type === "bind") {
      const file = statSync(source, { bigint: true });
      sourceIdentity = `${file.dev}:${file.ino}`;
    }
    return { type, source, sourceIdentity, name, destination, readWrite, propagation, mode };
  });
  const role = row.composeProject === managedProject ? row.composeService : null;
  return { id: row.id, role, mounts, tmpfs: row.tmpfs };
}

function verifyMaterializedMounts(peer) {
  const materialized = new Map(peer.mounts.map((mount) => [mount.destination, mount]));
  requireComplete(materialized.size === peer.mounts.length && Array.isArray(peer.legacyMounts));
  for (const request of peer.declaredMounts) {
    if (request.Type === "tmpfs") continue;
    const actual = materialized.get(request.Target);
    requireComplete(
      actual?.type === request.Type &&
        actual.source === request.Source &&
        actual.readWrite === !request.ReadOnly,
    );
  }
  for (const entry of peer.legacyMounts) {
    requireComplete(typeof entry === "string");
    const [source, target, flags = "", extra] = entry.split(":");
    requireComplete(
      extra === undefined && Boolean(target) && path.isAbsolute(source) && path.isAbsolute(target),
    );
    const actual = materialized.get(target);
    requireComplete(
      actual?.type === "bind" &&
        actual.source === realpathSync(source) &&
        actual.readWrite === !flags.split(",").includes("ro"),
    );
  }
}

/** Sample only the explicitly pinned local engine. A fresh sample is required to use the record. */
export async function observeManagedMountTopology(binding, docker, command = run) {
  const { engineSocket, containerName, installationId } = binding;
  function socketIdentity() {
    const socket = statSync(engineSocket, { bigint: true });
    requireComplete(realpathSync(engineSocket) === engineSocket && socket.isSocket());
    return `${socket.dev}:${socket.ino}`;
  }
  const engineSocketIdentity = socketIdentity();
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME };
  const local = (binary, args, options) =>
    command(binary, ["--host", `unix://${engineSocket}`, ...args], { ...options, env });
  const read = (args) => local(docker, args, { timeout: 15_000 });
  const engine = () => read(["info", "--format", "{{.ID}}"]);
  async function selected() {
    const result = await read([
      "inspect",
      "--type",
      "container",
      "--format",
      "{{json .}}",
      containerName,
    ]);
    const row = JSON.parse(result);
    requireComplete(
      row.Name === `/${containerName}` &&
        row.State?.Status === "running" &&
        fullId.test(row.Id) &&
        Number.isFinite(Date.parse(row.State.StartedAt)),
    );
    return { id: row.Id, startedAt: row.State.StartedAt };
  }
  const engineId = await engine();
  const { id: containerId, startedAt } = await selected();
  requireComplete(engineId);
  const inventory = await readContainerInventory(
    docker,
    {
      installationId,
      boundContainerId: containerId,
      engineSocketPaths: [engineSocket],
    },
    local,
  );
  const dev = inventory.containers.find((row) => row.id === containerId);
  requireComplete(
    dev?.state === "running" &&
      dev.composeService === "paseo" &&
      dev.composeProject &&
      dev.startedAt === startedAt,
  );
  const peers = inventory.containers.filter((row) => row.composeProject === dev.composeProject);
  if (peers.length !== 2 || !peers.some((row) => row.composeService === "gate"))
    throw new Error("Expected exactly the managed Dev and gate containers in the Compose project.");
  for (const peer of peers) {
    requireComplete(
      peer.state === "running" && peer.isolatedMounts && !peer.hostNetwork && !peer.engineSocket,
    );
    // Unknown and volume-driver sources cannot establish Host visibility from inspect alone.
    requireComplete(
      peer.mounts.every(
        (mount) =>
          mount.type === "tmpfs" ||
          (mount.type === "bind" && ["private", "rprivate"].includes(mount.propagation)),
      ),
    );
    verifyMaterializedMounts(peer);
  }
  const containers = inventory.containers
    .map((row) => mountEvidence(row, dev.composeProject))
    .sort((a, b) => a.id.localeCompare(b.id));
  const listed = (await read(["ps", "--all", "--quiet", "--no-trunc"]))
    .split(/\s+/u)
    .filter(Boolean)
    .sort();
  requireComplete(listed.join(" ") === containers.map(({ id }) => id).join(" "));
  const after = await selected();
  requireComplete(
    after.id === containerId &&
      after.startedAt === startedAt &&
      (await engine()) === engineId &&
      socketIdentity() === engineSocketIdentity,
  );
  return {
    version: 1,
    ...binding,
    engineId,
    engineSocketIdentity,
    containerId,
    startedAt,
    containers,
  };
}

/** Installer and upgrade paths publish only after verifying the Dev identity in that same container. */
export async function writeManagedMountTopology({
  root,
  docker,
  binding,
  readDevId,
  command = run,
  beforePublish,
}) {
  if (process.env.DOCKER_HOST || process.env.DOCKER_CONTEXT) {
    throw new Error("Managed mount topology requires the installer's local Docker context.");
  }
  const endpoint = await command(
    docker,
    ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"],
    { timeout: 15_000 },
  );
  requireComplete(endpoint.startsWith("unix:///"));
  const engineSocket = realpathSync(endpoint.slice("unix://".length));
  const input = { ...binding, engineSocket };
  const initial = await observeManagedMountTopology(input, docker, command);
  const privateRoot = statSync(root);
  requireComplete(
    realpathSync(root) === root &&
      privateRoot.isDirectory() &&
      privateRoot.uid === process.getuid?.() &&
      (privateRoot.mode & 0o077) === 0,
  );
  requireComplete(
    initial.containers.every(({ mounts }) =>
      mounts.every(({ type, source }) => type !== "bind" || !within(root, source)),
    ),
  );
  const dev = initial.containers.find(({ id }) => id === initial.containerId);
  requireComplete(
    (await readDevId(initial.containerId, engineSocket, dev.mounts)) === binding.devServerId,
  );
  const final = await observeManagedMountTopology(input, docker, command);
  requireComplete(JSON.stringify(initial) === JSON.stringify(final));
  writeJson(path.join(root, MANAGED_MOUNT_TOPOLOGY_FILE), final, beforePublish);
}

/** Separate capability so a coordinator cannot accidentally call an unfenced older producer. */
export function writeBoundedManagedMountTopology(options) {
  if (typeof options.command !== "function" || typeof options.beforePublish !== "function")
    throw new Error("Managed mount topology requires a bounded command and publication fence.");
  return writeManagedMountTopology(options);
}
