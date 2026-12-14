import { isPlainSystemdRoom, type InstallationConfig } from "./config.js";
import type { RestartExecutor } from "./restarts.js";

/**
 * How one maintenance entry point of the restart executor stands for an installation whose
 * non-Host environment is a plain-systemd room:
 *
 * - `room`: reviewed for a room. Restarting the room's daemon over its own connection, holding
 *   and releasing turns, and the approval policy values.
 * - `host`: Host maintenance reviewed beside a room. It stays for the Host, and any call that
 *   names the room's target (`container-daemon`, as an argument or as a job's `target`) is
 *   refused. `false` gives the refusal for a yes-or-no question instead of an error.
 * - `refused`: not offered for a room installation at all. Docker and Dev maintenance, and Host
 *   maintenance nobody has reviewed beside a room.
 */
export type RoomMaintenanceReview = "room" | "host" | { host: "false" } | "refused";

/**
 * Every maintenance entry point the coordinator can run, and how it stands for a room. This is
 * the one registry: the restart queue reaches maintenance only through `RestartExecutor`, and
 * `satisfies` makes the compiler refuse a new executor member until someone classifies it here.
 * At run time a member missing from this table is dropped for a room installation, so the
 * default is closed even for code the compiler did not see.
 */
export const ROOM_MAINTENANCE_REVIEW = {
  // Restarting and inspecting a daemon. For the room this runs over the room's own connection,
  // where the coordinator first checks that the daemon reports itself as a room.
  restart: "room",
  inspect: "room",
  restartWhenIdle: "room",
  holdCurrentTurns: "room",
  releaseCurrentTurns: "room",
  restartContinuationAvailable: "room",
  captureRestartContinuation: "room",
  releaseRestartContinuation: "room",
  prepareInterruption: "room",
  restartHeld: "room",
  observeInterruption: "room",
  initialActivationInstance: "host",
  reconcileInitialHostActivation: "host",
  // Host source updates and the Host's own installation steps.
  supportsUpdate: { host: "false" },
  sourceBase: "host",
  sourceWeb: "host",
  prepareUpdate: "host",
  installUpdate: "host",
  prepareInstallation: "host",
  verifyPreparedInstallation: "host",
  verifyDispatch: "host",
  verifyLateHostUpdate: "host",
  prepareCooperativePreparation: "host",
  dispatchCooperativePreparation: "host",
  observeCooperativePreparation: "host",
  hostLauncherPlan: "host",
  updateHostLauncher: "host",
  // Docker and Dev maintenance: a room's files come from outside Vorteo.
  supervisorPlan: "refused",
  restartSupervisor: "refused",
  factoryRuntimePlan: "refused",
  adoptFactoryRuntime: "refused",
  factoryRuntimeAdoptionRetired: "refused",
  engineRestartPlan: "refused",
  restartEngine: "refused",
  engineRecoveryPlan: "refused",
  recoverEngine: "refused",
  bootEntrySwitchPlan: "refused",
  switchBootEntry: "refused",
  guardDevRestart: "refused",
  captureDevRepair: "refused",
  prepareDevRepair: "refused",
  resolveWorkerLaunchCause: "refused",
  // Host maintenance not yet reviewed beside a room.
  maintenanceServices: "refused",
  discoverMaintenanceServices: "refused",
  observeMaintenanceServices: "refused",
  observeRecoveryAccess: "refused",
  inspectMonitor: "refused",
  monitorCompatible: "refused",
  validateMonitorPlan: "refused",
  installMonitor: "refused",
  brokerDeployment: "refused",
  brokerCompatible: "refused",
  validateBrokerPlan: "refused",
  installBroker: "refused",
  observeBrokerOutcome: "refused",
  sessionHostPlan: "refused",
  inspectSessionHost: "refused",
  applySessionHost: "refused",
  validateHelperPlan: "refused",
  validateHelperRollback: "refused",
  verifyHelperRecovery: "refused",
  installHelper: "refused",
} as const satisfies Record<keyof RestartExecutor, RoomMaintenanceReview>;

export class RoomMaintenanceRefusedError extends Error {
  constructor(entry: string) {
    super(`${entry} is not offered for a plain-systemd room`);
    this.name = "RoomMaintenanceRefusedError";
  }
}

function namesRoomTarget(args: readonly unknown[]): boolean {
  return args.some(
    (arg) =>
      arg === "container-daemon" ||
      (typeof arg === "object" &&
        arg !== null &&
        (arg as { target?: unknown }).target === "container-daemon"),
  );
}

/**
 * The executor a room installation's restart queue may use. Any other installation gets the
 * executor unchanged. `review` is a parameter only so the default-closed rule can be tested.
 */
export function roomReviewedExecutor<E extends RestartExecutor>(
  config: Pick<InstallationConfig, "container">,
  executor: E,
  review: Readonly<Record<string, RoomMaintenanceReview>> = ROOM_MAINTENANCE_REVIEW,
): E {
  if (!isPlainSystemdRoom(config.container)) return executor;
  const reviewed: Record<string, unknown> = {};
  const members = executor as unknown as Record<string, unknown>;
  for (const name of Object.keys(members)) {
    const value = members[name];
    const stance = Object.hasOwn(review, name) ? review[name] : "refused";
    if (stance === "refused" || value === undefined) continue;
    if (stance === "room" || typeof value !== "function") {
      reviewed[name] = typeof value === "function" ? value.bind(executor) : value;
      continue;
    }
    const call = value as (...args: unknown[]) => unknown;
    reviewed[name] = (...args: unknown[]) => {
      if (!namesRoomTarget(args)) return call.apply(executor, args);
      if (typeof stance === "object") return false;
      throw new RoomMaintenanceRefusedError(name);
    };
  }
  return reviewed as E;
}

/**
 * The coordinator routes a room may use, all about the room itself: health, its capabilities,
 * its profile and settings admission, its Claude sign-in recovery, and its own restart request
 * and receipt (the routes check that the target is the room). Every other route, including any
 * added later, is refused for a room.
 */
export const ROOM_ROUTES: readonly { method: string; path: RegExp }[] = [
  { method: "GET", path: /^\/api\/installation\/health$/ },
  { method: "GET", path: /^\/api\/installation\/capabilities$/ },
  { method: "GET", path: /^\/api\/installation\/profiles\/admission$/ },
  { method: "GET", path: /^\/api\/installation\/settings\/admission$/ },
  { method: "GET", path: /^\/api\/installation\/claude\/oauth\/recovery$/ },
  { method: "POST", path: /^\/api\/installation\/claude\/oauth\/recovery$/ },
  { method: "POST", path: /^\/api\/installation\/restart-requests$/ },
  { method: "GET", path: /^\/api\/installation\/restart-requests\/[^/]+$/ },
];

export function roomRouteAllowed(method: string, path: string): boolean {
  const asked = method === "HEAD" ? "GET" : method;
  return ROOM_ROUTES.some((route) => route.method === asked && route.path.test(path));
}
