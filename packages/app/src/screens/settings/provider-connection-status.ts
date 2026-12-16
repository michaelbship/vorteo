/**
 * Combined status for a connection that every environment shares. Pure so the
 * wording can be tested without rendering Settings.
 */
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { InstallationEnvironment } from "@getpaseo/protocol/execution-installation";
import { currentHostCredentialError } from "@/provider-usage/connection-action";
import type { ProviderUsage } from "@/provider-usage/types";

export function environmentLabel(environment: InstallationEnvironment) {
  return environment.kind === "host" ? "Host" : "Legacy container";
}

export type EnvironmentStateKind =
  | "ready"
  | "off"
  | "excluded"
  | "offline"
  | "attention"
  | "loading"
  | "none";

export interface EnvironmentState {
  environment: InstallationEnvironment;
  kind: EnvironmentStateKind;
  /** Short status shown when this environment differs from the rest. */
  label: string;
  error: string | null;
  /**
   * Switched on, but this environment's daemon still reports it off. Its sign-in action waits:
   * any recovery the usage cache holds predates the switch.
   */
  catchingUp?: boolean;
  usage: ProviderUsage | undefined;
  usageSupported: boolean;
  usageFailed: boolean;
}

export function classifyEnvironment(input: {
  /**
   * Whether the connection's switch reads on. An off connection reads "Off" and nothing else:
   * whatever the daemon last reported about it is not the owner's concern.
   */
  on: boolean;
  bound: boolean;
  excluded: boolean;
  connected: boolean;
  needsSignIn: boolean;
  credentialsMissing?: boolean;
  entry:
    | Pick<
        ProviderSnapshotEntry,
        "status" | "enabled" | "error" | "hostCredentialUnavailable" | "hostGrantExpiresAt"
      >
    | undefined;
  settled: boolean;
}): Pick<EnvironmentState, "kind" | "label" | "error" | "catchingUp"> {
  const { entry } = input;
  const state = (kind: EnvironmentStateKind, label: string, error: string | null = null) => ({
    kind,
    label,
    error,
  });
  if (!input.bound) return state("none", "Not set up");
  if (!input.on) return state("off", "Off");
  if (input.excluded) return state("excluded", "Off");
  if (!input.connected) return state("offline", "Offline");
  // Switched on, but this environment's daemon has not caught up yet: it is being checked. This
  // outranks a sign-in recovery that the usage cache may still hold from before.
  if (entry?.enabled === false) return { ...state("loading", "Checking"), catchingUp: true };
  if (input.needsSignIn) return state("attention", "Needs sign-in");
  if (!entry)
    return input.settled ? state("attention", "Not installed") : state("loading", "Checking");
  if (entry.status === "ready") return state("ready", "Ready");
  if (entry.status === "loading") return state("loading", "Checking");
  if (
    entry.hostCredentialUnavailable &&
    !currentHostCredentialError(entry, input.credentialsMissing === true)
  ) {
    return state("attention", input.credentialsMissing ? "Needs sign-in" : "Error");
  }
  return state(
    "attention",
    entry.status === "unavailable" ? "Unavailable" : "Error",
    entry.error ?? null,
  );
}

/**
 * Whether a connection's status deserves the danger colour: an expired or missing sign-in, or a
 * real error. Not installed, Checking, Off and Offline are ordinary states and stay muted.
 */
export function needsAttention(
  states: readonly Pick<EnvironmentState, "kind" | "label" | "error">[],
) {
  return states.some(
    (state) =>
      state.kind === "attention" &&
      (state.label === "Needs sign-in" || state.label === "Error" || Boolean(state.error)),
  );
}

/**
 * "Ready everywhere", or what differs per environment. A connection whose switch reads off reads
 * "Off" alone, whether or not any environment has it set up yet.
 */
export function describeConnectionStatus(
  states: readonly Pick<EnvironmentState, "kind" | "label" | "environment">[],
  on = true,
): string {
  if (!on) return "Off";
  const relevant = states.filter((state) => state.kind !== "none");
  if (!relevant.length) return "Not set up yet";
  const included = relevant.filter((state) => state.kind !== "excluded");
  const excluded = relevant.filter((state) => state.kind === "excluded");
  // Environments without this connection, so a Host-only sign-in is visible.
  const missing = states.filter((state) => state.kind === "none");
  const offIn = [
    ...excluded.map((state) => `Off in ${environmentLabel(state.environment)}`),
    ...missing.map((state) => `Not set up in ${environmentLabel(state.environment)}`),
  ];
  if (!included.length) return offIn.join(" · ");
  if (included.every((state) => state.kind === "ready")) {
    let ready = "Ready everywhere";
    if (included.length === 1)
      ready =
        states.length === 1 ? "Ready" : `Ready in ${environmentLabel(included[0]!.environment)}`;
    return [ready, ...offIn].join(" · ");
  }
  if (included.every((state) => state.kind === "loading"))
    return ["Checking", ...offIn].join(" · ");
  const parts = included.map((state) =>
    state.kind === "ready"
      ? `Ready in ${environmentLabel(state.environment)}`
      : `${environmentLabel(state.environment)}: ${state.label}`,
  );
  return [...parts, ...offIn].join(" · ");
}
