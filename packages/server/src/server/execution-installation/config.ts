import { PreviewBrokerDeploymentConfigurationSchema } from "@getpaseo/protocol/preview-broker-deployment";
import { InstallationLeadConfigurationSchema } from "@getpaseo/protocol/coordinator-configuration-settings";
import { PreviewBrokerConfigurationSchema } from "@getpaseo/protocol/preview-broker-maintenance";
import { PreviewMonitorConfigurationSchema } from "@getpaseo/protocol/preview-monitor-maintenance";
import { NativeHelperConfigurationSchema } from "@getpaseo/protocol/native-helper-maintenance";
import path from "node:path";
import { readFileSync } from "node:fs";
import { z } from "zod";
import {
  BootEntrySwitchConfigurationSchema,
  EngineRestartConfigurationSchema,
  EngineRecoveryConfigurationSchema,
  RecoveryOriginSchema,
  ExecutionInstallationSchema,
  FactoryGateConfigurationSchema,
  HostLauncherUpdateConfigurationSchema,
  FactoryRuntimeAdoptionConfigurationSchema,
  SupervisorMaintenanceConfigurationSchema,
  installationHasContainer,
  validateExecutionInstallation,
} from "@getpaseo/protocol/execution-installation";

import { DevRegistrationReferenceSchema } from "./maintenance/dev-registration.js";

const DaemonConnectionSchema = z.strictObject({
  endpoint: z.string().min(1),
  password: z.string().min(1),
});

export const ContainerSourceUpdatesSchema = z.strictObject({
  sourceRepository: z.string().startsWith("/"),
  toolingDirectory: z.string().startsWith("/"),
  integrationRef: z.string().regex(/^refs\/heads\/[a-zA-Z0-9_./-]+$/),
  receiptFile: z.string().startsWith("/"),
  docker: z.string().startsWith("/"),
  containerId: z.string().regex(/^[a-f0-9]{64}$/),
  user: z.string().regex(/^[a-z_][a-z0-9_-]*$/),
  node: z.string().startsWith("/"),
  home: z.string().startsWith("/"),
  releaseRoot: z.string().startsWith("/"),
  currentReleaseLink: z.string().startsWith("/"),
});
export type ContainerSourceUpdates = z.infer<typeof ContainerSourceUpdatesSchema>;

/** A unit of the owner account's `systemd --user` manager. The account is
 * explicit because, unlike a launchd `gui/<uid>` label, a unit name has none. */
export const SystemdUserServiceSchema = z.strictObject({
  kind: z.literal("systemd-user"),
  uid: z.number().int().nonnegative(),
  unit: z
    .string()
    .max(255)
    .regex(/^local\.vorteo\.[a-zA-Z0-9.-]+\.service$/),
});

/** A Linux/NixOS systemd system unit owned by another account; restarted over WebSocket. */
export const SystemdSystemServiceSchema = z.strictObject({
  kind: z.literal("systemd-system"),
  unit: z
    .string()
    .max(255)
    .regex(/^[a-zA-Z0-9._@-]+\.service$/),
});

const HostDaemonSchema = DaemonConnectionSchema.extend({
  startupValidation: z
    .strictObject({
      node: z.string().startsWith("/"),
      entrypoint: z.string().startsWith("/"),
      home: z.string().startsWith("/"),
    })
    .optional(),
  /** One-time Host launcher update adding the managed release link and root. */
  launcherUpdate: HostLauncherUpdateConfigurationSchema.optional(),
  /**
   * `"refused"`: the Host daemon runs no chats (the core of a rooms installation). The Host
   * daemon must agree by reporting `chatsRefused` (its unit sets `PASEO_NO_CHATS`), or the
   * coordinator refuses it (`hostChatsProblem`). Omitted keeps chats on the Host as before.
   */
  chats: z.literal("refused").optional(),
});

export const ContainerDaemonSchema = DaemonConnectionSchema.extend({
  /**
   * How the non-Host environment is hosted. Omitted means Docker Dev. `"room"` denotes a
   * Nix/systemd-managed plain room with no Docker engine or Compose project.
   *
   * This setting is never trusted alone. The environment's daemon reports what it runs as, and
   * the coordinator refuses the environment when the two disagree (`container-runtime.ts`). A
   * room accepts only the settings in `ROOM_REVIEWED_SETTINGS`.
   */
  runtime: z.enum(["docker", "room"]).optional(),
  persistentRegistration: DevRegistrationReferenceSchema.optional(),
  factoryRuntimeAdoption: FactoryRuntimeAdoptionConfigurationSchema.optional(),
  engineRestart: EngineRestartConfigurationSchema.optional(),
  engineRecovery: EngineRecoveryConfigurationSchema.optional(),
  /** Coordinator-tracked switch of Dev's daemon boot entry; refused with persistentRegistration. */
  bootEntrySwitch: BootEntrySwitchConfigurationSchema.optional(),
  factoryGate: FactoryGateConfigurationSchema.optional(),
  supervisorMaintenance: SupervisorMaintenanceConfigurationSchema.optional(),
});
export type ContainerDaemonConfig = z.infer<typeof ContainerDaemonSchema>;

const absolutePath = z.string().startsWith("/");

/**
 * How owners reach the interface. `tailscale` (the default when omitted) serves
 * `public.origin` as a tailnet HTTPS origin. `none` serves it only on Host loopback,
 * at exactly `http://localhost:<listenPort>`.
 */
export const InstallationAccessSchema = z.strictObject({
  remote: z.enum(["tailscale", "none"]),
  /**
   * Dev in gate mode or a plain-systemd room reaches the coordinator through a configured
   * route: an exact `hostname:port` such as `host.docker.internal:<listenPort>` (Docker gate)
   * or `127.0.0.1:<forwarderPort>` (systemd room loopback forwarder). The coordinator accepts
   * this authority only on agent API routes, never for the owner interface, and it is never one
   * of the authorities the owner interface is served under.
   */
  gateRoute: z
    .strictObject({
      authority: z.string().regex(/^[a-z0-9.-]+:\d{4,5}$/),
      /** Extra IPv4 listen address for Linux Docker bridges; Docker Desktop reaches loopback. */
      listenAddress: z.ipv4().optional(),
      /**
       * Required for a plain-systemd room, refused otherwise: a loopback port of its own that
       * the room's forwarder targets. Only the gate route's agent paths are served on it, only
       * under exactly `authority` (the forwarder must send it as Host; any other Host is
       * refused), only the room's own credential is accepted there, and a room's gate route is
       * served nowhere else.
       */
      roomListenPort: z.number().int().min(1024).max(65535).optional(),
    })
    .optional(),
});
export type InstallationAccess = z.infer<typeof InstallationAccessSchema>;

/** A launchd label (`gui/<uid>/local.vorteo.*`) or a systemd user unit. */
export const ServiceDescriptorSchema = z.union([
  z.strictObject({
    launchdService: z.string().regex(/^gui\/\d+\/local\.vorteo\.[a-zA-Z0-9.-]+$/),
  }),
  z.strictObject({ systemdService: SystemdUserServiceSchema }),
]);
export type ServiceDescriptor = z.infer<typeof ServiceDescriptorSchema>;

/**
 * Where the one-command installer put this installation. Every path is absolute.
 * Release upgrades and safety snapshots require it; older installations omit it.
 */
export const InstallationDeploymentSchema = z.strictObject({
  /** `~/vorteo`: holds `source`, `host`, `container` and `state`. */
  installRoot: absolutePath,
  /** Git checkout that release upgrades fetch tags into. */
  sourceDirectory: absolutePath,
  /** Dev's Compose deployment (`.env`, compose files, gate configuration). */
  containerDirectory: absolutePath.optional(),
  /** Coordinator self-replacement. Without it, upgrades stop after the Host daemon. */
  coordinator: z
    .strictObject({
      /** Symlink the coordinator service runs through; upgrades repoint it. */
      releaseLink: absolutePath,
      service: ServiceDescriptorSchema,
    })
    .optional(),
  /**
   * Symlink the Host service runs through. With it and no `sourceUpdates`, upgrades build
   * the Host release with the installer engine and repoint this link.
   */
  hostReleaseLink: absolutePath.optional(),
  /** Host daemon home (`PASEO_HOME`), captured by snapshots. */
  hostHome: absolutePath.optional(),
  /** Dev daemon home on the Host when it is a bind mount; otherwise snapshots use docker cp. */
  containerHome: absolutePath.optional(),
});
export type InstallationDeployment = z.infer<typeof InstallationDeploymentSchema>;

/**
 * `until-unadopt` keeps the saved sign-in until un-adopt restores it. `days` deletes it at the
 * earlier of `provenDays` after the account is proven on Dev (a Host refresh delivered and
 * acknowledged, then a Dev usage read without a sign-in rejection) and `capDays` after the first
 * projection. `none` saves nothing, so un-adopt leaves the home signed out.
 */
const CodexAdoptionRetentionSchema = z.strictObject({
  mode: z.enum(["until-unadopt", "days", "none"]),
  provenDays: z.number().int().nonnegative().max(3650),
  capDays: z.number().int().nonnegative().max(3650),
});

export const InstallationConfigSchema = z.strictObject({
  public: ExecutionInstallationSchema,
  /** Only an explicitly reviewed private configuration enables operational sampling. */
  operationalTelemetryEnabled: z.literal(true).optional(),
  /** Reviewed thread notified of failed or stalled coordinator updates. */
  installationLead: InstallationLeadConfigurationSchema.optional(),
  nativeHelper: NativeHelperConfigurationSchema.optional(),
  previewMonitor: PreviewMonitorConfigurationSchema.optional(),
  previewBroker: PreviewBrokerConfigurationSchema.optional(),
  previewBrokerDeployment: PreviewBrokerDeploymentConfigurationSchema.optional(),
  restartApprovalPolicy: z.strictObject({ hostRequestsAfter: z.string().datetime() }).optional(),
  /** Omission keeps owner attention; automatic restart requires explicit "auto". */
  restartHoldAfterDeadline: z.enum(["auto", "ask"]).optional(),
  /** Minutes a finish-current-turns restart hold waits before its deadline policy. Default 15. */
  restartHoldDeadlineMinutes: z
    .number()
    .int()
    .min(1)
    .max(24 * 60)
    .optional(),
  /**
   * Newest Host release job folders cleanup keeps beyond every referenced one. Default 3
   * (KEEP_NEWEST). Each release takes several GiB, so raise it only with disk to spare.
   */
  hostReleaseKeepNewest: z.number().int().min(1).max(50).optional(),
  /**
   * Host release cleanup after each Host source update: `off` does nothing, `dry-run` (the
   * default when absent) records what it would remove and why everything else stays in the
   * job's retention.json and removes nothing, and `on` removes. Any other value is refused.
   */
  hostReleaseCleanup: z.enum(["off", "dry-run", "on"]).optional(),
  containerSourceUpdates: ContainerSourceUpdatesSchema.optional(),
  /** Off by default. Full sign-in Claude accounts with Host-owned refresh; `true` opts in. */
  claudeHostRefresh: z.boolean().optional(),
  /**
   * Off by default. With Host-owned Claude refresh, `true` lets the coordinator run the Claude CLI
   * to renew a shared account directory. A failed CLI refresh erases the stored sign-in, so by
   * default the coordinator only reads and delivers what agents renew themselves.
   */
  claudeCoordinatorRefresh: z.boolean().optional(),
  /** Off by default. Shared Codex accounts sign in once on the Host and reach Dev; `true` opts in. */
  codexHostRefresh: z.boolean().optional(),
  /**
   * On by default when absent (`!== false`). Shared Antigravity accounts sign in once on the Host,
   * which refreshes and projects access-only tokens to Dev. Set `false` to disable.
   */
  antigravityHostRefresh: z.boolean().optional(),
  /**
   * How long Dev keeps the local Codex sign-in an adoption replaced, so un-adopt can restore it.
   * Absent means 7 days after the adoption is proven, and 30 days at most. See
   * `codexAdoptionRetention`.
   */
  codexAdoptionRetention: CodexAdoptionRetentionSchema.extend({
    /** For another person's account, for example `none`. */
    definitions: z.record(z.string().min(1), CodexAdoptionRetentionSchema).optional(),
  }).optional(),
  /** Reviewed record that the coordinator launcher sets `VORTEO_RELEASE_SEALS=enabled`.
   * Changes only through the `releaseSeals` coordinator setting, together with the launcher. */
  releaseSeals: z.literal("enabled").optional(),
  sourceUpdates: z
    .strictObject({
      sourceRepository: z.string().startsWith("/"),
      releaseRoot: z.string().startsWith("/"),
      currentReleaseLink: z.string().startsWith("/"),
      webDirectory: z.string().startsWith("/"),
      toolingDirectory: z.string().startsWith("/"),
      integrationRef: z.string().regex(/^refs\/heads\/[a-zA-Z0-9_./-]+$/),
    })
    .optional(),
  redirectOrigins: z
    .array(
      z.url().refine((value) => {
        const url = new URL(value);
        return url.protocol === "https:" && url.origin === value;
      }, "Redirect origins must be exact HTTPS origins"),
    )
    .optional(),
  recoveryOrigin: RecoveryOriginSchema.optional(),
  listenPort: z.number().int().min(1024).max(65535),
  webDistDir: z.string().min(1),
  stateDir: z.string().min(1),
  ownerPasswordFile: z.string().min(1).optional(),
  ownerPasswordHash: z.string().startsWith("$2"),
  hostAgentTokenHash: z.string().regex(/^[a-f0-9]{64}$/),
  containerAgentTokenHash: z.string().regex(/^[a-f0-9]{64}$/),
  // The Host service is tagged by its manager; exactly one descriptor is present.
  host: z.union([
    HostDaemonSchema.extend({
      launchdService: z.string().regex(/^gui\/\d+\/local\.vorteo\.[a-zA-Z0-9.-]+$/),
    }),
    HostDaemonSchema.extend({ systemdService: SystemdUserServiceSchema }),
    HostDaemonSchema.extend({ systemdSystemService: SystemdSystemServiceSchema }),
  ]),
  /** Absent for a Host-only installation; then `public.environments` lists only the Host. */
  container: ContainerDaemonSchema.optional(),
  access: InstallationAccessSchema.optional(),
  deployment: InstallationDeploymentSchema.optional(),
});
export type InstallationConfig = z.infer<typeof InstallationConfigSchema>;

/**
 * Host-owned Claude refresh stays opt-in: the default belongs to the Accounts owner, so only an
 * explicit `claudeHostRefresh: true` enables it.
 */
export function claudeHostRefreshEnabled(config: Pick<InstallationConfig, "claudeHostRefresh">) {
  return config.claudeHostRefresh === true;
}

/** The configured restart hold deadline in milliseconds, or undefined for the default. */
export function restartHoldDeadlineMs(
  config: Pick<InstallationConfig, "restartHoldDeadlineMinutes">,
): number | undefined {
  return config.restartHoldDeadlineMinutes === undefined
    ? undefined
    : config.restartHoldDeadlineMinutes * 60_000;
}

/** Whether the coordinator may run the Claude CLI to refresh. See `claudeCoordinatorRefresh`. */
export function claudeCoordinatorRefreshEnabled(
  config: Pick<InstallationConfig, "claudeCoordinatorRefresh">,
) {
  return config.claudeCoordinatorRefresh === true;
}

/** Installation config with a Dev container; container-only paths take this. */
export type ContainerInstallationConfig = InstallationConfig & { container: ContainerDaemonConfig };

export function hasContainer(config: InstallationConfig): config is ContainerInstallationConfig {
  return config.container !== undefined;
}

/** Use the ordinary Host-only runtime while retaining the owner's raw configuration for restore. */
export function projectHostOnlyConfig(config: InstallationConfig): InstallationConfig {
  const {
    container: _container,
    containerSourceUpdates: _containerSourceUpdates,
    nativeHelper: _nativeHelper,
    previewMonitor: _previewMonitor,
    previewBroker: _previewBroker,
    previewBrokerDeployment: _previewBrokerDeployment,
    access,
    deployment,
    ...host
  } = config;
  const publicConfig = {
    ...config.public,
    environments: config.public.environments.filter((env) => env.kind === "host"),
  };
  const projected: InstallationConfig = { ...host, public: publicConfig };
  if (access) projected.access = { remote: access.remote };
  if (deployment) {
    const { containerDirectory: _directory, containerHome: _home, ...hostDeployment } = deployment;
    projected.deployment = hostDeployment;
  }
  return projected;
}

/** True when the non-Host environment is a Nix/systemd plain room rather than Docker Dev. */
export function isPlainSystemdRoom(
  container: Pick<ContainerDaemonConfig, "runtime"> | undefined,
): boolean {
  return container?.runtime === "room";
}

/**
 * Every setting a plain-systemd room installation may carry. A room is refused any setting that
 * is not listed, so maintenance added to the schemas later is off for a room until someone
 * reviews it and adds it here. Listed: identity, listening, the two daemons' connections, owner
 * and agent credentials, access, restart policy, and Host-owned sign-in delivery. Not listed:
 * everything that drives Docker or a Compose project (source updates, registration, engine and
 * boot-entry maintenance, the Factory gate, supervisor replacement, Dev's deployment folders),
 * and Host maintenance that has not been reviewed beside a room.
 */
export const ROOM_REVIEWED_SETTINGS: ReadonlySet<string> = new Set([
  "public",
  "listenPort",
  "webDistDir",
  "stateDir",
  "ownerPasswordFile",
  "ownerPasswordHash",
  "hostAgentTokenHash",
  "containerAgentTokenHash",
  "host",
  "container",
  "access",
  "deployment",
  "operationalTelemetryEnabled",
  "installationLead",
  "restartApprovalPolicy",
  "restartHoldAfterDeadline",
  "restartHoldDeadlineMinutes",
  "redirectOrigins",
  "recoveryOrigin",
  "claudeHostRefresh",
  "claudeCoordinatorRefresh",
  "codexHostRefresh",
  "codexAdoptionRetention",
  "container.endpoint",
  "container.password",
  "container.runtime",
  "deployment.installRoot",
  "deployment.sourceDirectory",
  "deployment.coordinator",
  "deployment.hostReleaseLink",
  "deployment.hostHome",
]);

/** The settings a room installation carries that `ROOM_REVIEWED_SETTINGS` does not list. */
export function roomConfigurationProblems(config: InstallationConfig): string[] {
  if (!isPlainSystemdRoom(config.container)) return [];
  const present = (section: object | undefined, prefix: string) =>
    Object.entries(section ?? {})
      .filter(([, value]) => value !== undefined)
      .map(([key]) => `${prefix}${key}`);
  return [
    ...present(config, ""),
    ...present(config.container, "container."),
    ...present(config.deployment, "deployment."),
  ].filter((name) => !ROOM_REVIEWED_SETTINGS.has(name));
}

/**
 * True when upgrades rebuild Dev: an installation with Dev whose deployment the installer
 * manages. Adoption records `containerDirectory` only for such a Dev; an installation not yet
 * adopted keeps the old behavior until adoption decides. A plain-systemd room is never a Dev
 * that upgrades rebuild: its files come from outside Vorteo.
 */
export function managedDev(config: Pick<InstallationConfig, "container" | "deployment">): boolean {
  if (config.container === undefined || isPlainSystemdRoom(config.container)) return false;
  return !config.deployment || config.deployment.containerDirectory !== undefined;
}

/** Dev settings for container-only paths. Host-only installations refuse them plainly. */
export function requireContainer(config: InstallationConfig): ContainerDaemonConfig {
  if (!config.container) throw new Error("This installation has no Dev container");
  return config.container;
}

/** The loopback connection for one environment; Dev exists only with a container. */
export function requireEnvironmentDaemon(
  config: InstallationConfig,
  kind: "host" | "container",
): { endpoint: string; password: string } {
  return kind === "host" ? config.host : requireContainer(config);
}

/** Daemon restart targets this installation has: the Host, plus Dev when it exists. */
export function daemonTargets(
  config: Pick<InstallationConfig, "public">,
): ("host" | "container-daemon")[] {
  return installationHasContainer(config.public) ? ["host", "container-daemon"] : ["host"];
}

export function remoteAccess(config: Pick<InstallationConfig, "access">): "tailscale" | "none" {
  return config.access?.remote ?? "tailscale";
}

export type CodexAdoptionRetention = z.infer<typeof CodexAdoptionRetentionSchema>;

/**
 * The owner's rule (2026-11-24): delete Dev's saved sign-in 7 days after the adoption is proven,
 * and 30 days after the first projection regardless. It applies to every adopted account unless
 * the installation configuration sets another rule.
 */
export const DEFAULT_CODEX_ADOPTION_RETENTION: CodexAdoptionRetention = {
  mode: "days",
  provenDays: 7,
  capDays: 30,
};

/** The rule for one adopted definition: its override, the installation's rule, or the default. */
export function codexAdoptionRetention(
  config: Pick<InstallationConfig, "codexAdoptionRetention">,
  definitionId: string,
): CodexAdoptionRetention {
  const configured = config.codexAdoptionRetention;
  const override = configured?.definitions?.[definitionId];
  if (override) return override;
  if (!configured) return DEFAULT_CODEX_ADOPTION_RETENTION;
  return { mode: configured.mode, provenDays: configured.provenDays, capDays: configured.capDays };
}

/** Same rule as Claude: only an explicit `codexHostRefresh: true` enables it. */
export function codexHostRefreshEnabled(config: Pick<InstallationConfig, "codexHostRefresh">) {
  return config.codexHostRefresh === true;
}

/** Enabled by default when absent; explicit `false` disables as a safe kill switch. */
export function antigravityHostRefreshEnabled(
  config: Pick<InstallationConfig, "antigravityHostRefresh">,
) {
  return config.antigravityHostRefresh !== false;
}

export function hostLaunchdService(config: InstallationConfig): string {
  if (!("launchdService" in config.host))
    throw new Error("Host operations through systemd are not supported yet");
  return config.host.launchdService;
}

export function readInstallationConfig(file: string): InstallationConfig {
  return parseInstallationConfig(readFileSync(file, "utf8"));
}

/** Validates configuration text exactly as startup does. */
export function parseInstallationConfig(text: string): InstallationConfig {
  const config = InstallationConfigSchema.parse(JSON.parse(text));
  validateExecutionInstallation(config.public);
  if (process.platform === "darwin" && !("launchdService" in config.host))
    throw new Error("A macOS Host requires its launchd service");
  if (config.hostAgentTokenHash === config.containerAgentTokenHash)
    throw new Error("Host and Dev installation request credentials must be distinct");
  if (config.sourceUpdates) {
    const update = config.sourceUpdates;
    const entrypoint = path.join(
      update.currentReleaseLink,
      "packages/server/dist/scripts/supervisor-entrypoint.js",
    );
    if (
      config.host.startupValidation?.entrypoint !== entrypoint ||
      config.webDistDir !== update.webDirectory
    )
      throw new Error(
        "Source updates require the selected release launcher and managed web directory",
      );
  }
  for (const target of [config.host, ...(config.container ? [config.container] : [])]) {
    if (!/^127\.0\.0\.1:\d+$/.test(target.endpoint)) {
      throw new Error("Installation management connects only to explicit host loopback endpoints");
    }
  }
  if (config.container && config.host.password === config.container.password) {
    throw new Error("Host and container daemon credentials must be distinct");
  }
  validateEnvironmentSet(config);
  validateGateRoute(config);
  validateAccess(config);
  return config;
}

/** `container` and a public `container` environment come and go together. */
function validateEnvironmentSet(config: InstallationConfig): void {
  const publicContainer = config.public.environments.some(
    (environment) => environment.kind === "container",
  );
  if (publicContainer !== (config.container !== undefined))
    throw new Error(
      config.container
        ? "A Dev container requires its public container environment"
        : "A Host-only installation lists only the Host environment",
    );
  if (!config.container && (config.containerSourceUpdates || config.deployment?.containerDirectory))
    throw new Error("Dev container settings require a configured Dev container");
  const unreviewed = roomConfigurationProblems(config);
  if (unreviewed.length)
    throw new Error(`Settings not reviewed for a plain-systemd room: ${unreviewed.join(", ")}`);
  validateCoreChats(config);
}

/**
 * A room installation's core runs no chats, and a core that runs no chats still renews full
 * sign-in Claude accounts. Both are refused at load time, so one forgotten setting fails closed.
 * `host.chats` only makes the coordinator raise the alarm: the Host unit's `PASEO_NO_CHATS` is
 * the wall.
 */
function validateCoreChats(config: InstallationConfig): void {
  if (isPlainSystemdRoom(config.container) && config.host.chats !== "refused")
    throw new Error(
      'A plain-systemd room installation requires host.chats: "refused" (the core runs no chats)',
    );
  // With no Host chats nothing else renews a full sign-in Claude account (see
  // ClaudeOAuthRefresher), so its access token would expire everywhere it is delivered.
  if (
    config.host.chats === "refused" &&
    claudeHostRefreshEnabled(config) &&
    !claudeCoordinatorRefreshEnabled(config)
  )
    throw new Error(
      'host.chats: "refused" with claudeHostRefresh requires claudeCoordinatorRefresh: true; no Host chat renews the Claude sign-in',
    );
}

/** The gate route's authority and listener never overlap what the owner interface is served on. */
function validateGateRoute(config: InstallationConfig): void {
  const route = config.access?.gateRoute;
  if (!route) return;
  const ownerAuthorities = [
    `127.0.0.1:${config.listenPort}`,
    `localhost:${config.listenPort}`,
    new URL(config.public.origin).host,
    ...(config.recoveryOrigin ? [new URL(config.recoveryOrigin).host] : []),
    ...(config.redirectOrigins ?? []).map((origin) => new URL(origin).host),
  ];
  if (ownerAuthorities.includes(route.authority))
    throw new Error("The gate route authority must not be an owner authority");
  if (!isPlainSystemdRoom(config.container)) {
    if (route.roomListenPort !== undefined)
      throw new Error("access.gateRoute.roomListenPort is only for a plain-systemd room");
    return;
  }
  if (route.roomListenPort === undefined)
    throw new Error("A plain-systemd room's gate route requires access.gateRoute.roomListenPort");
  if (route.listenAddress !== undefined)
    throw new Error("A plain-systemd room's gate route listens on loopback only");
  const taken = [config.host.endpoint, config.container?.endpoint]
    .map((endpoint) => Number(endpoint?.split(":")[1]))
    .concat(config.listenPort);
  if (taken.includes(route.roomListenPort))
    throw new Error("access.gateRoute.roomListenPort must be a port of its own");
}

function validateAccess(config: InstallationConfig): void {
  if (remoteAccess(config) !== "none") return;
  if (config.public.origin !== `http://localhost:${config.listenPort}`)
    throw new Error("Local-only access serves exactly http://localhost:<listenPort>");
  if (config.recoveryOrigin || config.redirectOrigins?.length)
    throw new Error("Local-only access has no remote recovery or redirect origins");
}
