import { access } from "node:fs/promises";

/**
 * Daemon network environment modes read from `PASEO_NETWORK_MODE`.
 *
 * - `host`: `PASEO_NETWORK_MODE` is unset or the empty string (native Host daemon).
 * - `gate`: Docker Dev container behind the network gate (exactly `gate`).
 * - `room`: Plain-systemd non-Docker room behind a room gate (exactly `room`).
 * - `other`: Any other value, including blank, padded and misspelt ones. It is a non-Host
 *   environment with no Docker gate route and no room standing.
 *
 * The reading is closed: nothing but a missing variable makes a daemon the Host, and a value is
 * never repaired by trimming or case folding into a mode with more reach.
 */
export type DaemonNetworkMode = "host" | "gate" | "room" | "other";

export function daemonNetworkMode(env: NodeJS.ProcessEnv = process.env): DaemonNetworkMode {
  const raw = env.PASEO_NETWORK_MODE;
  if (raw === undefined || raw === "") return "host";
  if (raw === "gate") return "gate";
  if (raw === "room") return "room";
  return "other";
}

/**
 * True whenever the daemon runs as an isolated non-Host environment (Docker Dev container
 * or plain-systemd room), regardless of whether Docker markers (`/.dockerenv`) exist.
 */
export function isNonHostNetworkMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return daemonNetworkMode(env) !== "host";
}

/** True only for Docker Dev containers in gate mode (`PASEO_NETWORK_MODE=gate`). */
export function isDockerGateMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return daemonNetworkMode(env) === "gate";
}

/**
 * What this daemon runs as, reported in `server_info.environmentRuntime` so the installation
 * coordinator can compare it with its own `container.runtime` setting:
 *
 * - `room`: exactly `PASEO_NETWORK_MODE=room`.
 * - `docker`: a container marker file, with any mode but `room`. Docker always leaves the
 *   marker; Docker Dev in Tailscale mode runs without the mode variable, so the marker is its
 *   only evidence. Gate mode without the marker is `other`: a room unit given the gate value by
 *   mistake must never pass for Docker, which would save its password on the Host.
 * - `host`: no mode variable and no container marker.
 * - `other`: any other mode value outside a container.
 *
 * Room mode wins over a marker: a room that also looks like a container is still a room.
 * `containerMarker` is undefined until the marker files have been looked for; a daemon that
 * needs the answer then reports nothing, which the coordinator reads as no evidence.
 */
export type DaemonEnvironmentRuntime = "host" | "docker" | "room" | "other";

const CONTAINER_MARKERS = ["/.dockerenv", "/run/.containerenv"];

/** Whether a container runtime left its marker file in this filesystem. */
export async function containerMarkerPresent(): Promise<boolean> {
  const found = await Promise.all(
    CONTAINER_MARKERS.map((marker) =>
      access(marker).then(
        () => true,
        () => false,
      ),
    ),
  );
  return found.includes(true);
}

export function daemonEnvironmentRuntime(
  env: NodeJS.ProcessEnv,
  containerMarker: boolean | undefined,
): DaemonEnvironmentRuntime | undefined {
  const mode = daemonNetworkMode(env);
  if (mode === "room") return "room";
  if (containerMarker === undefined) return undefined;
  if (containerMarker) return "docker";
  return mode === "host" ? "host" : "other";
}

/**
 * Whether this daemon runs no chats (C1: the core's Host daemon). Any non-empty
 * `PASEO_NO_CHATS` refuses chats, including values that read as "no", so a mistyped value never
 * reopens a core to chats. Only an unset or empty variable keeps chats on, as every existing
 * installation expects. The coordinator's `host.chats: "refused"` must agree
 * (`hostChatsProblem`).
 */
export function daemonRunsNoChats(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.PASEO_NO_CHATS;
  return raw !== undefined && raw !== "";
}
