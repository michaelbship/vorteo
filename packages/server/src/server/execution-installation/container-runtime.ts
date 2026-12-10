import type { ContainerDaemonConfig, InstallationConfig } from "./config.js";

/**
 * The coordinator's `container.runtime` setting and the environment daemon's own report
 * (`server_info.environmentRuntime`) are two settings in two processes. Every protection for a
 * plain-systemd room hangs on them agreeing, so they are compared wherever the coordinator
 * reaches the environment, and a disagreement is refused rather than resolved toward Docker.
 */
export class ContainerRuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContainerRuntimeError";
  }
}

type ConfiguredRuntime = Pick<ContainerDaemonConfig, "runtime">;

function described(reported: string | undefined): string {
  if (reported === undefined) return "does not report its environment runtime";
  if (reported === "room") return "reports plain-systemd room mode";
  if (reported === "docker") return "reports a Docker container";
  if (reported === "host") return "reports Host mode outside a container";
  return "reports an unknown environment runtime";
}

/**
 * Why the coordinator must not talk to this environment at all, or null. A configured room
 * must say it is a room; a daemon that says it is a room must be configured as one.
 */
export function containerRuntimeMismatch(
  container: ConfiguredRuntime,
  reported: string | undefined,
): string | null {
  if (container.runtime === "room")
    return reported === "room"
      ? null
      : `The environment is configured as a plain-systemd room (container.runtime: "room"), but its daemon ${described(reported)}. Set PASEO_NETWORK_MODE=room on the room's unit or correct the coordinator's configuration. The coordinator refused the connection.`;
  if (reported === "room")
    return `The environment's daemon ${described(reported)}, but the coordinator's configuration does not set container.runtime: "room". A room is never treated as Docker Dev. Set container.runtime to "room". The coordinator refused the connection.`;
  return null;
}

/**
 * Why Dev must not be saved as a connected host on the Host daemon, or null. Saving hands every
 * Host agent the environment's password, so it needs the daemon's own word that it is a Docker
 * container. Silence (an older daemon) and Host mode (a unit without its mode variable) are not
 * that word.
 */
export function dockerDevEvidenceProblem(
  container: ConfiguredRuntime,
  reported: string | undefined,
): string | null {
  const mismatch = containerRuntimeMismatch(container, reported);
  if (mismatch) return mismatch;
  if (container.runtime === "room" || reported === "docker") return null;
  return `The environment's daemon ${described(reported)}, so the coordinator cannot tell it from a plain-systemd room. It was not saved as a connected host on the Host daemon. Update the environment's daemon, or set PASEO_NETWORK_MODE on its unit.`;
}

/** Throws when the environment a connection reached is not what the configuration says. */
export function assertContainerRuntime(
  container: ConfiguredRuntime,
  reported: string | undefined,
): void {
  const mismatch = containerRuntimeMismatch(container, reported);
  if (mismatch) throw new ContainerRuntimeError(mismatch);
}

/** Throws when a Host configured to run no chats does not report that it runs none. */
export function assertHostChats(
  host: Pick<InstallationConfig["host"], "chats">,
  reported: boolean | undefined,
): void {
  const problem = hostChatsProblem(host, reported);
  if (problem) throw new ContainerRuntimeError(problem);
}

/**
 * Why the coordinator must not talk to the Host daemon, or null. This is an alarm, not the wall:
 * the Host unit's `PASEO_NO_CHATS` is what stops chats, and the owner's app reaches the Host
 * daemon directly. With `host.chats: "refused"`
 * the Host daemon must itself report `chatsRefused: true` in `server_info`; an older daemon or
 * a unit without `PASEO_NO_CHATS` would run chats in the core's account. Without the setting
 * the Host runs chats as before, whatever it reports.
 */
export function hostChatsProblem(
  host: Pick<InstallationConfig["host"], "chats">,
  reported: boolean | undefined,
): string | null {
  if (host.chats !== "refused" || reported === true) return null;
  return `The coordinator's configuration says the Host runs no chats (host.chats: "refused"), but the Host daemon ${reported === false ? "reports that it runs chats" : "does not report that it runs no chats"}. Set PASEO_NO_CHATS=1 on the Host daemon's unit or update it. The coordinator refused its own connection, but this is only an alarm: the owner's app may still start chats on that Host until its unit sets the variable.`;
}
