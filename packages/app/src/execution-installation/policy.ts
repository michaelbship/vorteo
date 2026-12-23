import { reportBootFailure } from "@/appearance/boot-failure";
import {
  installationHasContainer,
  validateExecutionInstallation,
  type ExecutionInstallation,
  type InstallationEnvironment,
} from "@getpaseo/protocol/execution-installation";
import { isWeb } from "@/constants/platform";
import { isDemoSession, readDemoInstallation } from "@/demo/mode";
import { isIsolatedDemoPreview } from "@/demo/preview";

// Validate the complete descriptor before deriving the list of runnable servers. Credential
// restrictions and migration still need to know about an old container until retirement.
export function readExecutionInstallation(
  scope: "runtime" | "constraints" = "runtime",
): ExecutionInstallation | null {
  const descriptor = readValidatedInstallation();
  if (!descriptor || scope === "constraints" || !installationHasDev(descriptor)) return descriptor;
  return {
    ...descriptor,
    environments: descriptor.environments.filter((entry) => entry.kind === "host"),
  };
}

function readValidatedInstallation(): ExecutionInstallation | null {
  // Demo sessions get a simulated installation; the isolated preview has none until Demo is chosen.
  if (isDemoSession() || isIsolatedDemoPreview) return readDemoInstallation();
  if (!isWeb || typeof window === "undefined") return null;
  const descriptor: unknown = Reflect.get(globalThis, "__VORTEO_EXECUTION_INSTALLATION__");
  if (descriptor === undefined) return null;
  let installation: ExecutionInstallation;
  try {
    installation = validateExecutionInstallation(descriptor);
  } catch (error) {
    reportBootFailure("installation-invalid");
    throw error;
  }
  if (installation.origin !== window.location.origin) {
    reportBootFailure("installation-origin-mismatch");
    throw new Error("Installation descriptor does not belong to this origin");
  }
  return installation;
}

export function findInstallationEnvironment(
  installation: ExecutionInstallation | null,
  serverId: string,
): InstallationEnvironment | null {
  return (
    installation?.environments.find((environment) => environment.serverId === serverId) ?? null
  );
}

// COMPAT(retiredEnvironmentIdGlobal): added 2026-12-22; read alongside the strict descriptor
// until retiredEnvironmentId moves into ExecutionInstallationSchema after 2027-06-22.
export function readRetiredExecutionEnvironmentId(): string | null {
  if (isDemoSession() || isIsolatedDemoPreview) return null;
  if (!isWeb || typeof window === "undefined") return null;
  const value: unknown = Reflect.get(globalThis, "__VORTEO_RETIRED_ENVIRONMENT_ID__");
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * True when the installation has a Dev container beside the Host. Host-only installations
 * hide Dev rows, choices and copy; outside an installation there is no Dev to show.
 */
export function installationHasDev(installation: ExecutionInstallation | null): boolean {
  return installation !== null && installationHasContainer(installation);
}

const HOST_KINDS: readonly InstallationEnvironment["kind"][] = ["host"];

export function installationEnvironmentKinds(
  _installation: ExecutionInstallation | null,
): readonly InstallationEnvironment["kind"][] {
  return HOST_KINDS;
}

export function installationDefaultServerId(
  installation: ExecutionInstallation | null,
): string | null {
  return installationHostServerId(installation);
}

// The installation's Host daemon, which owns installation-wide work such as adding projects.
export function installationHostServerId(
  installation: ExecutionInstallation | null,
): string | null {
  return (
    installation?.environments.find((environment) => environment.kind === "host")?.serverId ?? null
  );
}

export function allowBrowserAutomation(installation: ExecutionInstallation | null): boolean {
  // Disable the entire automation bridge in the privileged installation client.
  // Capability omission alone is insufficient: unsolicited commands must also be denied.
  return installation === null;
}

export function allowClientPlugins(
  installation: ExecutionInstallation | null,
  serverId: string,
): boolean {
  return (
    installation === null ||
    installation.environments.some(
      (environment) => environment.kind === "host" && environment.serverId === serverId,
    )
  );
}
