import type { ExecutionInstallation } from "@getpaseo/protocol/execution-installation";
import {
  findInstallationEnvironment,
  readExecutionInstallation,
} from "@/execution-installation/policy";

/**
 * Legacy Dev containers are retired in favor of Home Host + Workers and must not be
 * offered as a target in Bring in conversations.
 */
export function isImportableConversationHost(
  host: { serverId: string },
  installation: ExecutionInstallation | null = readExecutionInstallation("constraints"),
): boolean {
  return findInstallationEnvironment(installation, host.serverId)?.kind !== "container";
}

export function filterImportableConversationHosts<T extends { serverId: string }>(
  hosts: readonly T[],
  installation: ExecutionInstallation | null = readExecutionInstallation("constraints"),
): T[] {
  return hosts.filter((host) => isImportableConversationHost(host, installation));
}
