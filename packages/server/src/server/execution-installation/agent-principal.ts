import { createHash, timingSafeEqual } from "node:crypto";
import type { ExecutionEnvironmentKind } from "@getpaseo/protocol/execution-installation";
import type { InstallationConfig } from "./config.js";

/**
 * Who an installation agent credential speaks for: exactly one environment, named by the
 * coordinator's own configuration and never by anything the caller sends. Routes that accept
 * either agent credential resolve it here, so a credential cannot be read as one kind for
 * authentication and another for the environment it then acts on.
 */
export interface InstallationAgentPrincipal {
  readonly kind: ExecutionEnvironmentKind;
  readonly requester: "host-agent" | "container-agent";
  /** The one daemon this credential is bound to. */
  readonly serverId: string;
}

export function matchesToken(token: string | null, hash: string): boolean {
  if (!token) return false;
  const actual = createHash("sha256").update(token).digest();
  return timingSafeEqual(actual, Buffer.from(hash, "hex"));
}

type PrincipalConfig = Pick<
  InstallationConfig,
  "hostAgentTokenHash" | "containerAgentTokenHash" | "container" | "public"
>;

/**
 * The principal for a bearer token, or null. A credential whose environment the installation
 * does not have authenticates as nobody: a Host-only installation's unused Dev credential, or
 * any credential whose environment is missing from the public list.
 */
export function installationAgentPrincipal(
  config: PrincipalConfig,
  token: string | null,
): InstallationAgentPrincipal | null {
  let kind: ExecutionEnvironmentKind;
  if (matchesToken(token, config.hostAgentTokenHash)) kind = "host";
  else if (config.container !== undefined && matchesToken(token, config.containerAgentTokenHash))
    kind = "container";
  else return null;
  const environment = config.public.environments.find((item) => item.kind === kind);
  if (!environment) return null;
  return {
    kind,
    requester: kind === "host" ? "host-agent" : "container-agent",
    serverId: environment.serverId,
  };
}
