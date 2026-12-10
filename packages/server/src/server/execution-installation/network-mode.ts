/**
 * Daemon network environment modes read from `PASEO_NETWORK_MODE`.
 *
 * - `host`: `PASEO_NETWORK_MODE` is unset or blank (native Host daemon).
 * - `gate`: Docker Dev container behind the network gate (`PASEO_NETWORK_MODE=gate`).
 * - `room`: Plain-systemd non-Docker room behind a room gate (`PASEO_NETWORK_MODE=room`).
 * - `other`: Any other non-empty `PASEO_NETWORK_MODE` value (treated as non-Host, non-gate).
 */
export type DaemonNetworkMode = "host" | "gate" | "room" | "other";

export function daemonNetworkMode(env: NodeJS.ProcessEnv = process.env): DaemonNetworkMode {
  const raw = env.PASEO_NETWORK_MODE?.trim();
  if (!raw) return "host";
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
