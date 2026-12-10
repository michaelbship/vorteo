import type { IncomingHttpHeaders } from "node:http";
import type { InstallationEnvironment } from "@getpaseo/protocol/execution-installation";
import type { InstallationConfig } from "./config.js";

interface LocalRequest {
  headers: IncomingHttpHeaders;
  socket: { remoteAddress?: string; localPort?: number };
}

type RoomListenerConfig = Pick<InstallationConfig, "access">;

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * True when the request arrived on the listener reserved for a plain-systemd room
 * (`access.gateRoute.roomListenPort`). A room's forwarder is a loopback client on the
 * coordinator's own machine and chooses every header it sends, so neither its address nor its
 * Host header tells it from the owner. The listener it reached is the one fact it cannot choose.
 */
export function arrivedOnRoomListener(
  config: RoomListenerConfig,
  req: Pick<LocalRequest, "socket">,
): boolean {
  const port = config.access?.gateRoute?.roomListenPort;
  return port !== undefined && req.socket.localPort === port;
}

/** Only a direct request to either fixed loopback authority can select local credentials. */
export function localInstallationOrigin(
  config: Pick<InstallationConfig, "listenPort"> & Partial<RoomListenerConfig>,
  req: LocalRequest,
): string | null {
  if (arrivedOnRoomListener(config, req)) return null;
  const host = req.headers.host;
  const localHost =
    host === `127.0.0.1:${config.listenPort}` || host === `localhost:${config.listenPort}`;
  if (!localHost || !LOOPBACK.has(req.socket.remoteAddress ?? "")) return null;
  if (
    Object.keys(req.headers).some((name) => name === "forwarded" || name.startsWith("x-forwarded-"))
  ) {
    return null;
  }
  return `http://${host}`;
}

export function localInstallationEnvironments(
  config: Pick<InstallationConfig, "host" | "public">,
): InstallationEnvironment[] {
  const endpoint = new URL(`http://${config.host.endpoint}`);
  if (
    !["127.0.0.1", "localhost"].includes(endpoint.hostname) ||
    endpoint.host !== config.host.endpoint ||
    endpoint.username ||
    endpoint.password
  ) {
    throw new Error("Local installation access requires a configured loopback Host endpoint");
  }
  return config.public.environments.map((environment) =>
    environment.kind === "host"
      ? { ...environment, endpoint: config.host.endpoint, useTls: false }
      : environment,
  );
}
