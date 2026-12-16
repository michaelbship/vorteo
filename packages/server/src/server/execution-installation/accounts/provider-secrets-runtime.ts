import { access } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import {
  SPEECH_SECRETS_ADOPT_ROUTE,
  SpeechSecretsAdoptionSchema,
  type SpeechSecretsSites,
} from "./speech-secrets-adoption.js";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { dirname, join } from "node:path";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import { GatewayAccountCreateRequestSchema } from "@getpaseo/protocol/provider-login";
import { gatewayAddressAllowed } from "../../gateway/gateway-address.js";
import { normalizeGatewayAddress } from "../../gateway/gateway-client.js";
import {
  SPEECH_DEFAULT_BASE_URL,
  SPEECH_SECRET_SITES,
  SpeechSecretSiteSchema,
  SpeechSecretFieldSchema,
  SpeechSecretUpdatesSchema,
  type GatewaySecretSetRequest,
  type SpeechSecretUpdate,
  type ProviderSecretsStatus,
} from "@getpaseo/protocol/provider-secrets";
import {
  codexHostRefreshEnabled,
  requireEnvironmentDaemon,
  type InstallationConfig,
} from "../config.js";
import { connectInstallationDaemon, createInstallationRegistrationAdmission } from "../daemon.js";
import type { InstallationSettingsService } from "../settings/service.js";
import { readClaudeSetupFile, writeClaudeSetupFile } from "./claude-setup-file.js";
import { ClaudeSetupDeliveryError } from "./claude-setup-delivery.js";
import { keepOutOfTimeMachine } from "../../time-machine-exclusion.js";
import {
  ProviderSecretsAuthority,
  ProviderSecretsConflictError,
  ProviderSecretsUnsupportedError,
  type ProviderSecretsPolicy,
} from "./provider-secrets-authority.js";
import {
  ProviderSecretsDeliveryError,
  ProviderSecretsReceiptSchema,
} from "./provider-secrets-delivery.js";
import { PROVIDER_SECRETS_ROUTE } from "./provider-secrets-consumer.js";
import { gatewaySecretStateFile } from "./gateway-secret-state.js";

const EnvSchema = z.record(z.string(), z.string());
const GatewaySetupTagSchema = z.object({ provider: z.literal("gateway") });
const GatewaySetupSchema = GatewayAccountCreateRequestSchema.pick({
  creationId: true,
  address: true,
  plainHttp: true,
}).extend({ provider: z.literal("gateway") });

/** By its tag alone, so a malformed gateway never stops ordinary key sync for other accounts. */
function isGatewayDefinition(definition: InstallationProvider | undefined): boolean {
  return GatewaySetupTagSchema.safeParse(definition?.accountSetup).success;
}

/** Strict: only the gateway authority reads it, and a malformed definition stops only that. */
function gatewayAddress(definition: InstallationProvider | undefined) {
  const setup = definition?.accountSetup;
  // Keep the staged catalog type and the expected gateway shape at this boundary.
  if (!isGatewayDefinition(definition)) return undefined;
  const gateway = GatewaySetupSchema.safeParse(setup);
  if (!gateway.success || definition?.providerType !== "claude")
    throw new ProviderSecretsDeliveryError();
  const address = normalizeGatewayAddress(gateway.data.address);
  if (!address || !gatewayAddressAllowed(address, gateway.data.plainHttp === true))
    throw new ProviderSecretsDeliveryError();
  return address;
}

const DELIVERY_CAPABILITIES = {
  gateway: "gatewayKeyDelivery",
  speech: "speechSecretDelivery",
} as const;

interface DaemonFeatures {
  installationSettingsAuthority?: boolean;
  providerSecretDelivery?: boolean;
  speechSecretDelivery?: boolean;
  gatewayKeyDelivery?: boolean;
}
interface RuntimeOverrides {
  /** Features and provider env of one daemon. Injected by tests. */
  inspect?: (kind: "host" | "container") => Promise<{
    features: DaemonFeatures | undefined;
    providers: Record<string, { env?: unknown } | undefined>;
  }>;
  fetch?: typeof fetch;
  /**
   * The coordinator's shared daemon connections. Reading a gateway's missing key through them
   * costs no handshake, and a new connection (a daemon restart or reconnect) is the reason to
   * look. Without it every check opens its own connection.
   */
  connect?: (kind: "host") => Promise<GatewayKeyReader>;
  gatewayKeyMissing?: (kind: "host", providerId: string) => Promise<boolean>;
  now?: () => Date;
  /** Warnings that name a failure class only, never a path or a key. */
  warn?: (message: string) => void;
  /** Marks the folder holding the coordinator's copy of gateway keys out of backups. */
  excludeFromBackups?: (folder: string) => Promise<boolean>;
  platform?: NodeJS.Platform;
}

/** A failure's class for a log line: its system code or its name, never its message. */
function failureClass(error: unknown): string {
  // The private-file reader hides the cause on purpose; this is all it says.
  if (error instanceof ClaudeSetupDeliveryError) return "unreadable or not private";
  if (error instanceof Error && "code" in error && typeof error.code === "string")
    return error.code;
  return error instanceof Error ? error.name : "unknown";
}

const FEATURE_CACHE_MS = 5 * 60_000;

/** What the missing-key check needs from a daemon connection. */
export interface GatewayKeyReader {
  getLastServerInfoMessage(): object | null | undefined;
  getProvidersSnapshot(): Promise<{
    entries: ReadonlyArray<{ provider: string; status?: string; errorCode?: string | null }>;
  }>;
  close(): Promise<void>;
}

const KEY_CHECK_FIRST_RETRY_MS = 5_000;
const KEY_CHECK_LONGEST_RETRY_MS = 5 * 60_000;
const backoff = (attempts: number) =>
  Math.min(KEY_CHECK_FIRST_RETRY_MS * 2 ** Math.max(0, attempts - 1), KEY_CHECK_LONGEST_RETRY_MS);

interface DaemonKeyView {
  info: object;
  entries: Map<string, { status?: string; errorCode?: string | null }>;
  reads: number;
  nextReadAt: number;
  reading?: Promise<void>;
}

/**
 * Which gateway accounts a daemon reports without their key. A new daemon connection (a start,
 * restart, reconnect or restore) is the reason to look; the answer is then kept for that
 * connection. A daemon answers before its providers finish loading, so an entry still loading
 * or absent is read again on a backoff until it settles. An account reported missing is
 * answered again on a backoff until `delivered` records a successful delivery.
 */
// KNOWN-LIMITATION(gateway-key-loss-without-reconnect): a key file lost while the daemon stays connected is not noticed until the daemon reconnects or the owner saves the key again; accepted because a restore restarts the daemon and the owner's re-save delivers again; to close: have the daemon push a gateway_key_missing change to the coordinator, or re-read on a slow timer.
export function createGatewayKeyMissingCheck(
  connect: (kind: "host") => Promise<GatewayKeyReader>,
  now: () => number = Date.now,
) {
  const views = new Map<"host", DaemonKeyView>();
  const retries = new Map<string, { attempts: number; nextAt: number }>();
  const settled = (entry: { status?: string } | undefined) =>
    entry !== undefined && entry.status !== "loading";

  async function readOnce(view: DaemonKeyView, client: GatewayKeyReader) {
    try {
      const { entries } = await client.getProvidersSnapshot();
      view.entries = new Map(entries.map((entry) => [entry.provider, entry]));
    } finally {
      view.reads += 1;
      view.nextReadAt = now() + backoff(view.reads);
      view.reading = undefined;
    }
  }

  function read(view: DaemonKeyView, client: GatewayKeyReader) {
    view.reading ??= readOnce(view, client);
    return view.reading;
  }

  return {
    async missing(kind: "host", providerId: string): Promise<boolean> {
      const client = await connect(kind);
      try {
        const info = client.getLastServerInfoMessage();
        if (!info) return false;
        let view = views.get(kind);
        if (view?.info !== info) {
          view = { info, entries: new Map(), reads: 0, nextReadAt: 0 };
          views.set(kind, view);
          for (const key of retries.keys()) if (key.startsWith(`${kind}\0`)) retries.delete(key);
        }
        if (!settled(view.entries.get(providerId)) && now() >= view.nextReadAt) {
          try {
            await read(view, client);
          } catch {
            // An unread snapshot is read again after its backoff.
            return false;
          }
        }
        if (view.entries.get(providerId)?.errorCode !== "gateway_key_missing") return false;
        const key = `${kind}\0${providerId}`;
        const retry = retries.get(key);
        if (retry && now() < retry.nextAt) return false;
        const attempts = (retry?.attempts ?? 0) + 1;
        retries.set(key, { attempts, nextAt: now() + backoff(attempts) });
        return true;
      } finally {
        await client.close();
      }
    },
    /** The daemon accepted this account's key: it is no longer missing on this connection. */
    delivered(kind: "host", providerId: string) {
      views.get(kind)?.entries.set(providerId, { status: "ready" });
      retries.delete(`${kind}\0${providerId}`);
    },
  };
}

/** Owner-only coordinator service for static provider secrets. Never exposes stored values. */
export function createProviderSecretsRuntime(
  config: InstallationConfig,
  settings: Pick<InstallationSettingsService, "snapshot"> &
    Partial<Pick<InstallationSettingsService, "gatewayDefinitionsUnavailable">>,
  assertRegistrationReadiness?: (target: "host" | "container-daemon") => void,
  overrides: RuntimeOverrides = {},
) {
  const assertReady = createInstallationRegistrationAdmission(config, assertRegistrationReadiness);
  const configuration = structuredClone(config);
  const file = join(config.stateDir, "provider-secrets", "state.json");
  const request = overrides.fetch ?? fetch;
  const inspect =
    overrides.inspect ??
    (async (kind: "host" | "container") => {
      const client = await connectInstallationDaemon(config, kind);
      try {
        const features = client.getLastServerInfoMessage()?.features;
        const providers = (await client.getDaemonConfig()).config.providers;
        return { features, providers };
      } finally {
        await client.close();
      }
    });
  const keyCheck = createGatewayKeyMissingCheck(
    overrides.connect ?? ((kind) => connectInstallationDaemon(config, kind)),
    () => (overrides.now?.() ?? new Date()).getTime(),
  );
  const supported = new Map<string, number>();
  const imports = new Map<
    string,
    {
      serverId: string;
      kind: "host" | "container";
      revision: number;
      expiresAt: number;
      sites?: SpeechSecretsSites;
    }
  >();
  const readiness = (kind: "host" | "container") =>
    assertReady(kind === "host" ? "host" : "container-daemon");
  function environment(serverId: string) {
    const found = config.public.environments.find((item) => item.serverId === serverId);
    if (!found) return undefined;
    return { kind: found.kind, label: found.kind === "host" ? "Host" : "Legacy container" };
  }
  function definition(definitionId: string) {
    const snapshot = settings.snapshot();
    if (snapshot.conflicts || !snapshot.settings) throw new ProviderSecretsDeliveryError();
    const selected = snapshot.settings.providerDefinitions?.find(
      (item) => item.id === definitionId,
    );
    return { snapshot, selected };
  }
  function policy(definitionId: string, kind?: "gateway"): ProviderSecretsPolicy {
    const { snapshot, selected } = definition(definitionId);
    const revision = Math.max(1, snapshot.revision);
    if (!selected || isGatewayDefinition(selected) !== (kind === "gateway"))
      return { revision, removed: true, targets: [] };
    const address = kind === "gateway" ? gatewayAddress(selected) : undefined;
    const removed = selected.removed === true;
    return {
      revision,
      removed,
      ...(address && !removed ? { gatewayAddress: address } : {}),
      targets: Object.entries(selected.bindings)
        .filter(([serverId]) => environment(serverId) !== undefined)
        .map(([serverId, providerId]) => ({
          serverId,
          providerId,
          excluded:
            removed ||
            (kind === "gateway" && environment(serverId)?.kind !== "host") ||
            selected.policy.enabled === false ||
            Boolean(
              snapshot.settings?.resourceExclusions[serverId]?.providerIds?.includes(selected.id),
            ),
        })),
    };
  }
  async function deliver(
    delivery: import("./provider-secrets-delivery.js").ProviderSecretsDelivery,
  ) {
    const target = environment(delivery.serverId);
    if (!target) throw new ProviderSecretsDeliveryError();
    if (delivery.kind === "gateway" && delivery.values.key !== undefined && target.kind !== "host")
      throw new ProviderSecretsDeliveryError();
    if (Object.keys(delivery.values).length > 0) readiness(target.kind);
    if (!isDeepStrictEqual(config, configuration)) throw new ProviderSecretsDeliveryError();
    const capability = delivery.kind
      ? DELIVERY_CAPABILITIES[delivery.kind]
      : "providerSecretDelivery";
    const capabilityKey = `${target.kind}:${capability}`;
    const checked = supported.get(capabilityKey);
    if (checked === undefined || Date.now() - checked > FEATURE_CACHE_MS) {
      const { features } = await inspect(target.kind);
      if (features?.installationSettingsAuthority !== true || features[capability] !== true)
        throw new ProviderSecretsUnsupportedError();
      supported.set(capabilityKey, Date.now());
    }
    const daemon = requireEnvironmentDaemon(config, target.kind);
    const response = await request(`http://${daemon.endpoint}${PROVIDER_SECRETS_ROUTE}`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${daemon.password}`, "Content-Type": "application/json" },
      body: JSON.stringify(delivery),
    });
    if (response.status === 404) {
      supported.delete(capabilityKey);
      throw new ProviderSecretsUnsupportedError();
    }
    if (!response.ok) throw new ProviderSecretsDeliveryError();
    const receipt = ProviderSecretsReceiptSchema.parse(await response.json());
    // KNOWN-LIMITATION(gateway-receipt-check-order): "handled" is recorded here, before the authority checks that the receipt matches the delivery; accepted because a mismatched receipt is refused there and the daemon's next reconnect reads the key state again; to close: record "handled" only after the authority accepts the receipt, through a callback from the gateway authority.
    if (delivery.kind === "gateway" && delivery.values.key !== undefined && target.kind === "host")
      keyCheck.delivered("host", delivery.providerId);
    return receipt;
  }
  const authority = new ProviderSecretsAuthority({
    installationId: config.public.installationId,
    read: () => readClaudeSetupFile(file) ?? [],
    persist: (state) => writeClaudeSetupFile(file, state),
    definitions: () => {
      const snapshot = settings.snapshot();
      if (snapshot.conflicts) return [];
      return (snapshot.settings?.providerDefinitions ?? [])
        .filter(
          (item) =>
            !item.removed && !isGatewayDefinition(item) && Object.keys(item.bindings).length > 0,
        )
        .map((item) => item.id);
    },
    policy,
    environment,
    readEnvironment: async (serverId) => {
      const target = environment(serverId);
      if (!target) throw new ProviderSecretsDeliveryError();
      readiness(target.kind);
      const { providers } = await inspect(target.kind);
      return Object.fromEntries(
        Object.entries(providers).map(([id, provider]) => {
          const env = EnvSchema.safeParse(provider?.env ?? {});
          return [id, env.success ? env.data : undefined];
        }),
      );
    },
    deliver,
    now: overrides.now ?? (() => new Date()),
  });
  const speech = new ProviderSecretsAuthority({
    kind: "speech",
    installationId: config.public.installationId,
    read: () => readClaudeSetupFile(join(config.stateDir, "provider-secrets", "speech.json")) ?? [],
    persist: (state) =>
      writeClaudeSetupFile(join(config.stateDir, "provider-secrets", "speech.json"), state),
    definitions: () => [...SPEECH_SECRET_SITES],
    policy: (id) => {
      SpeechSecretSiteSchema.parse(id);
      const snapshot = settings.snapshot();
      if (!snapshot.settings || snapshot.conflicts) throw new ProviderSecretsDeliveryError();
      return {
        // Speech delivery generations belong to the credential records, not general settings.
        revision: 1,
        removed: false,
        targets: config.public.environments.map((item) => ({
          serverId: item.serverId,
          providerId: id,
          excluded: false,
        })),
      };
    },
    environment,
    readEnvironment: async (serverId) => {
      const target = environment(serverId);
      if (!target) throw new ProviderSecretsDeliveryError();
      readiness(target.kind);
      const { features } = await inspect(target.kind);
      if (features?.speechSecretDelivery !== true) throw new ProviderSecretsUnsupportedError();
      const daemon = requireEnvironmentDaemon(config, target.kind);
      const nonce = randomUUID();
      const revision = Math.max(1, settings.snapshot().revision);
      const pending = {
        serverId,
        kind: target.kind,
        revision,
        expiresAt: (overrides.now?.() ?? new Date()).getTime() + 10_000,
        sites: undefined as SpeechSecretsSites | undefined,
      };
      imports.set(nonce, pending);
      try {
        const response = await request(`http://${daemon.endpoint}${SPEECH_SECRETS_ADOPT_ROUTE}`, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
          headers: {
            Authorization: `Bearer ${daemon.password}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            nonce,
            installationId: config.public.installationId,
            serverId,
            policyRevision: revision,
          }),
        });
        if (!response.ok || !pending.sites) throw new ProviderSecretsDeliveryError();
        return pending.sites;
      } finally {
        imports.delete(nonce);
      }
    },
    deliver,
    now: overrides.now ?? (() => new Date()),
  });
  const gatewayKeyMissing = overrides.gatewayKeyMissing ?? keyCheck.missing;
  // The coordinator's copy of each gateway key stays out of Time Machine, as the Host's does, so
  // a withdrawn or rotated key does not live on in backups. Checked on every save; off macOS
  // there is nothing to mark.
  const platform = overrides.platform ?? process.platform;
  const excludeFromBackups = overrides.excludeFromBackups ?? keepOutOfTimeMachine;
  function protectGatewayKeyFolder(folder: string): void {
    if (platform !== "darwin") return;
    const run = async () => {
      // Nothing to mark before the first key is saved.
      if (
        !(await access(folder).then(
          () => true,
          () => false,
        ))
      )
        return;
      const marked = await excludeFromBackups(folder).catch(() => false);
      if (!marked)
        overrides.warn?.("Could not keep the coordinator's gateway key folder out of Time Machine");
    };
    void run();
  }
  let gateway: ProviderSecretsAuthority | undefined;
  const gatewayReady = gatewaySecretStateFile(config)
    .then((gatewayFile) => {
      if (!gatewayFile) {
        overrides.warn?.(
          "Gateway keys are not handled: their coordinator state would sit inside an installation snapshot. Hosts drop the key of a removed or excluded gateway themselves.",
        );
        return undefined;
      }
      gateway = new ProviderSecretsAuthority({
        kind: "gateway",
        installationId: config.public.installationId,
        read: () => readClaudeSetupFile(gatewayFile) ?? [],
        persist: (state) => {
          writeClaudeSetupFile(gatewayFile, state);
          protectGatewayKeyFolder(dirname(gatewayFile));
        },
        definitions: () => {
          const snapshot = settings.snapshot();
          if (snapshot.conflicts) return [];
          return (snapshot.settings?.providerDefinitions ?? [])
            .filter((item) => !item.removed && gatewayAddress(item) !== undefined)
            .map((item) => item.id);
        },
        policy: (id) => policy(id, "gateway"),
        environment,
        readEnvironment: async () => ({}),
        gatewayKeyMissing: async (serverId, providerId) => {
          const target = environment(serverId);
          return target?.kind === "host" ? gatewayKeyMissing("host", providerId) : false;
        },
        deliver,
        now: overrides.now ?? (() => new Date()),
      });

      protectGatewayKeyFolder(dirname(gatewayFile));
      return gateway;
    })
    .catch((error: unknown) => {
      // KNOWN-LIMITATION(gateway-coordinator-state-unreadable): while the coordinator cannot load its gateway key state, it neither delivers nor withdraws gateway keys; accepted because a Host drops the key of a gateway the installation policy removes or excludes on its own, and this warning names the failure; to close: let the coordinator send keyless withdrawals from the definitions alone.
      overrides.warn?.(
        `Gateway key state could not be loaded (${failureClass(error)}); gateway keys are neither delivered nor withdrawn until it loads. Hosts still drop the key of a removed or excluded gateway.`,
      );
      return undefined;
    });

  async function gatewayAuthority(): Promise<ProviderSecretsAuthority> {
    const service = await gatewayReady;
    if (!service) throw new ProviderSecretsDeliveryError();
    return service;
  }

  function existing(definitionId: string, kind?: "gateway") {
    const { selected } = definition(definitionId);
    if (!selected || isGatewayDefinition(selected) !== (kind === "gateway"))
      throw new ProviderSecretsDefinitionMissing();
    if (kind === "gateway") gatewayAddress(selected);
    return selected;
  }
  /**
   * Without Host-owned Codex sign-in, Codex refresh grants stay per environment. With it, the
   * account connects once through the coordinator and no per-environment hint is reported.
   */
  function withAccountSignIn(status: ProviderSecretsStatus): ProviderSecretsStatus {
    if (codexHostRefreshEnabled(config)) return status;
    const { selected } = definition(status.definitionId);
    const codexAccount =
      selected?.providerType === "codex" &&
      (selected.accountSetup?.provider === "codex" ||
        Object.values(selected.bindings).some((id) => id.startsWith("codex-account-")));
    if (!selected || !codexAccount || selected.removed) return status;
    const policyTargets = policy(status.definitionId).targets;
    return {
      ...status,
      accountSignIn: {
        provider: "codex",
        synchronized: false,
        environments: policyTargets
          .filter((target) => !target.excluded)
          .map((target) => {
            const { kind, label } = environment(target.serverId)!;
            return { serverId: target.serverId, kind, label };
          }),
      },
    };
  }
  const reconcile = () =>
    Promise.all([
      authority.reconcile(),
      speech.reconcile(),
      // While saved gateways cannot be read, their absence is not a removal: no key check,
      // delivery or withdrawal runs until a restart loads them.
      gatewayReady.then((service) =>
        settings.gatewayDefinitionsUnavailable?.() ? undefined : service?.reconcile(),
      ),
    ]);
  const kick = () => {
    void reconcile().catch(() => {});
  };
  return {
    acceptSpeechAdoption: (
      body: unknown,
      identity: { kind: "host" | "container"; serverId: string },
    ) => {
      const input = SpeechSecretsAdoptionSchema.safeParse(body);
      if (!input.success) throw new ProviderSecretsDeliveryError();
      const pending = imports.get(input.data.nonce);
      if (
        !pending ||
        pending.sites ||
        pending.expiresAt <= (overrides.now?.() ?? new Date()).getTime() ||
        pending.kind !== identity.kind ||
        pending.serverId !== identity.serverId ||
        pending.serverId !== input.data.serverId ||
        pending.revision !== input.data.policyRevision ||
        input.data.installationId !== config.public.installationId
      )
        throw new ProviderSecretsDeliveryError();
      pending.sites = input.data.sites;
    },
    invalidateGatewayAddress: async (
      definitionId: string,
      previousCanonicalAddress: string,
      committedSettingsRevision: number,
    ) => {
      if (normalizeGatewayAddress(previousCanonicalAddress) !== previousCanonicalAddress)
        throw new ProviderSecretsConflictError();
      const service = await gatewayAuthority();
      await service.invalidateGatewayAddress(definitionId, committedSettingsRevision);
      kick();
    },
    gatewayAddressWithdrawalComplete: (
      definitionId: string,
      serverId: string,
      providerId: string,
    ) => gateway?.gatewayAddressWithdrawalComplete(definitionId, serverId, providerId) ?? false,
    read: (definitionId?: string, kind?: "speech" | "gateway") => {
      if (kind === "gateway") {
        if (definitionId === undefined)
          return gatewayAuthority().then((service) => service.statuses());
        if (existing(definitionId, "gateway").removed) throw new ProviderSecretsDefinitionMissing();
        return gatewayAuthority().then((service) => [service.status(definitionId)]);
      }
      if (kind === "speech") {
        if (definitionId !== undefined) SpeechSecretSiteSchema.parse(definitionId);
        return definitionId === undefined ? speech.statuses() : [speech.status(definitionId)];
      }
      if (definitionId === undefined) return authority.statuses().map(withAccountSignIn);
      existing(definitionId);
      return [withAccountSignIn(authority.status(definitionId))];
    },
    set: async (definitionId: string, name: string, value: string) => {
      if (existing(definitionId).removed) throw new ProviderSecretsDeliveryError();
      await authority.set(definitionId, name, value);
      kick();
      return [withAccountSignIn(authority.status(definitionId))];
    },
    setGateway: async ({ definitionId, expectedRevision, value }: GatewaySecretSetRequest) => {
      if (existing(definitionId, "gateway").removed) throw new ProviderSecretsDefinitionMissing();
      const service = await gatewayAuthority();
      await service.setGateway(definitionId, expectedRevision, value);
      kick();
      return [service.status(definitionId)];
    },
    setSpeech: async (sites: SpeechSecretUpdate[]) => {
      const updates = SpeechSecretUpdatesSchema.parse(sites).map(
        ({ definitionId, expectedRevision, values }) => {
          const changes = Object.fromEntries(
            Object.entries(values).filter(
              (entry): entry is [string, string | null] => entry[1] !== undefined,
            ),
          );
          if (
            changes.baseUrl === null ||
            (Object.hasOwn(changes, "apiKey") && !Object.hasOwn(changes, "baseUrl"))
          )
            changes.baseUrl = SPEECH_DEFAULT_BASE_URL;
          return { definitionId, expectedRevision, changes };
        },
      );
      await speech.updateMany(updates);
      kick();
      return updates.map(({ definitionId }) => speech.status(definitionId));
    },
    clear: async (
      definitionId: string,
      name: string,
      kind?: "speech",
      expectedRevision?: number,
    ) => {
      if (kind === "speech") {
        SpeechSecretSiteSchema.parse(definitionId);
        SpeechSecretFieldSchema.parse(name);
        if (expectedRevision === undefined) throw new ProviderSecretsDeliveryError();
        await speech.updateMany([
          {
            definitionId,
            expectedRevision,
            changes:
              name === "baseUrl"
                ? { baseUrl: SPEECH_DEFAULT_BASE_URL }
                : { apiKey: null, baseUrl: SPEECH_DEFAULT_BASE_URL },
          },
        ]);
        kick();
        return [speech.status(definitionId)];
      }
      // KNOWN-LIMITATION(gateway-key-withdraw-only): there is no way to withdraw a gateway's key and keep the gateway; clearing refuses gateway definitions, so the owner replaces the key or removes the gateway; accepted because rotating the key at the gateway is the real remedy for a leak; to close: a gateway variant of the clear request that withdraws the key from every environment and leaves the definition.
      existing(definitionId);
      await authority.clear(definitionId, name);
      kick();
      return [withAccountSignIn(authority.status(definitionId))];
    },
    reconcile: async () => {
      await reconcile();
    },
  };
}
export type ProviderSecretsRuntime = ReturnType<typeof createProviderSecretsRuntime>;

export class ProviderSecretsDefinitionMissing extends Error {
  constructor() {
    super("The shared provider does not exist");
  }
}
