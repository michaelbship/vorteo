import { z } from "zod";
import {
  GATEWAY_API_KEY_FIELD,
  GatewaySecretValueSchema,
  isProviderSecretName,
  isInstallationSecretName,
  isSpeechSecretField,
  type ProviderSecretEnvironmentStatus,
  type ProviderSecretsStatus,
} from "@getpaseo/protocol/provider-secrets";
import {
  ProviderSecretsDeliveryError,
  providerSecretsDeliveryDigest,
  type ProviderSecretsDelivery,
  type ProviderSecretsReceipt,
} from "./provider-secrets-delivery.js";

const NameSchema = z.string().refine(isInstallationSecretName);
const RevisionSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const SecretSchema = z.strictObject({
  value: z.string().min(1),
  updatedAt: z.string().datetime(),
  source: z.enum(["owner", "imported"]),
});
const TargetSchema = z.strictObject({
  serverId: z.string().min(1),
  providerId: z.string().min(1),
  excluded: z.boolean(),
  applied: z.boolean(),
  gatewayWithdrawal: z.literal(true).optional(),
  conflicts: z.array(NameSchema),
});
const RecordSchema = z.strictObject({
  definitionId: z.string().min(1),
  revision: RevisionSchema,
  policyRevision: RevisionSchema,
  /** One-time adoption of values already present in environment configuration. */
  scanned: z.boolean(),
  cleared: z.array(NameSchema).optional(),
  secrets: z.record(NameSchema, SecretSchema),
  gateway: z
    .strictObject({
      address: z.string().nullable(),
      keyRevision: RevisionSchema.optional(),
      fenceRevision: RevisionSchema.optional(),
    })
    .optional(),
  conflicts: z.array(z.strictObject({ name: NameSchema, serverIds: z.array(z.string()) })),
  targets: z.array(TargetSchema),
});
export const ProviderSecretsStateSchema = z.array(RecordSchema);
export type ProviderSecretsState = z.infer<typeof ProviderSecretsStateSchema>;
type SecretsRecord = z.infer<typeof RecordSchema>;
type EnvironmentProviders = Record<string, Record<string, string> | undefined>;

export interface ProviderSecretsPolicy {
  revision: number;
  gatewayAddress?: string;
  /** Removed, or no longer in the shared catalog. Values are withdrawn and discarded. */
  removed: boolean;
  targets: Array<{ serverId: string; providerId: string; excluded: boolean }>;
}

/** Thrown by `deliver` when a daemon does not advertise providerSecretDelivery. */
export class ProviderSecretsUnsupportedError extends Error {
  constructor() {
    super("The daemon does not support provider key synchronization");
  }
}

interface AuthorityPorts {
  kind?: "speech" | "gateway";
  installationId: string;
  read(): unknown;
  persist(state: ProviderSecretsState): void;
  /** Shared definitions eligible for secrets, in catalog order. */
  definitions(): string[];
  policy(definitionId: string): ProviderSecretsPolicy;
  environment(serverId: string): { kind: "host" | "container"; label: string } | undefined;
  /** Every provider env in one environment, for one-time import. Throws when unreachable. */
  readEnvironment(serverId: string): Promise<EnvironmentProviders>;
  deliver(delivery: ProviderSecretsDelivery): Promise<ProviderSecretsReceipt>;
  gatewayKeyMissing?(serverId: string, providerId: string): Promise<boolean>;
  now(): Date;
}

function matchesDeliveryReceipt(
  delivery: ProviderSecretsDelivery,
  receipt: ProviderSecretsReceipt,
): boolean {
  return (
    receipt.kind === delivery.kind &&
    receipt.installationId === delivery.installationId &&
    receipt.serverId === delivery.serverId &&
    receipt.definitionId === delivery.definitionId &&
    receipt.providerId === delivery.providerId &&
    receipt.revision === delivery.revision &&
    receipt.policyRevision === delivery.policyRevision &&
    receipt.digest === providerSecretsDeliveryDigest(delivery) &&
    (delivery.kind !== "gateway" || receipt.conflicts.length === 0)
  );
}

function last4(value: string): string | null {
  return value.length >= 16 ? value.slice(-4) : null;
}

/**
 * Canonical static provider secrets (API keys and tokens). Values stay in this state and are
 * delivered to daemons only; status views carry names, last four characters and timestamps.
 */
export class ProviderSecretsAuthority {
  private records: ProviderSecretsState;
  private queue: Promise<void> = Promise.resolve();
  private persistenceFailed = false;
  private reconciliation: Promise<void> | null = null;
  /** Last delivery failure per definition and environment. Messages never contain values. */
  private readonly failures = new Map<string, string>();

  constructor(private readonly ports: AuthorityPorts) {
    const parsed = ProviderSecretsStateSchema.safeParse(ports.read());
    if (!parsed.success) throw new ProviderSecretsDeliveryError();
    this.records = parsed.data;
    if (this.records.some((record) => Boolean(record.gateway) !== (ports.kind === "gateway")))
      throw new ProviderSecretsDeliveryError();
    if (
      this.records.some((record) =>
        Object.keys(record.secrets).some((name) => !this.validName(name)),
      )
    )
      throw new ProviderSecretsDeliveryError();
    if (new Set(this.records.map((record) => record.definitionId)).size !== this.records.length)
      throw new ProviderSecretsDeliveryError();
  }

  private record(definitionId: string) {
    return this.records.find((item) => item.definitionId === definitionId);
  }

  status(definitionId: string): ProviderSecretsStatus {
    if (this.persistenceFailed) throw new ProviderSecretsDeliveryError();
    const policy = this.ports.policy(definitionId);
    const record = this.records.find((item) => item.definitionId === definitionId);
    if (this.ports.kind === "gateway") return this.gatewayStatus(definitionId, policy, record);
    const current = this.currentPolicy(record, policy);
    const environments: ProviderSecretEnvironmentStatus[] = [];
    for (const target of policy.targets) {
      const environment = this.ports.environment(target.serverId);
      if (!environment) continue;
      const entry: ProviderSecretEnvironmentStatus = {
        serverId: target.serverId,
        kind: environment.kind,
        status: "pending",
      };
      const saved = record?.targets.find(
        (item) => item.serverId === target.serverId && item.providerId === target.providerId,
      );
      const failure = this.failures.get(`${definitionId}\0${target.serverId}`);
      if (target.excluded) entry.status = "excluded";
      else if (!record) entry.message = `Checking existing keys in ${environment.label}`;
      else if (current && saved?.applied) {
        entry.status = "delivered";
        if (saved.conflicts.length > 0) {
          entry.status = "failed";
          entry.conflicts = [...saved.conflicts];
          entry.message = `${environment.label} has a different ${saved.conflicts.join(", ")}. Set the key here to replace it.`;
        }
      } else if (failure) {
        entry.status = "failed";
        entry.message = failure;
      } else entry.message = `Reaching ${environment.label}`;
      environments.push(entry);
    }
    return this.withSpeechStatus(
      {
        definitionId,
        secrets: Object.entries(record?.secrets ?? {})
          .map(([name, secret]) => ({
            name,
            last4: last4(secret.value),
            updatedAt: secret.updatedAt,
            source: secret.source,
          }))
          .sort((left, right) => left.name.localeCompare(right.name)),
        environments,
        conflicts: structuredClone(record?.conflicts ?? []),
        ready:
          record !== undefined &&
          environments.every((item) => item.status === "delivered" || item.status === "excluded"),
      },
      record,
    );
  }

  private gatewayStatus(
    definitionId: string,
    policy: ProviderSecretsPolicy,
    record: SecretsRecord | undefined,
  ): ProviderSecretsStatus {
    const address = record?.gateway?.address;
    const key =
      address && address === policy.gatewayAddress
        ? record?.secrets[GATEWAY_API_KEY_FIELD]
        : undefined;
    const current = this.currentPolicy(record, policy);
    const environments: ProviderSecretEnvironmentStatus[] = [];
    for (const target of policy.targets) {
      const environment = this.ports.environment(target.serverId);
      if (!environment) continue;
      const entry: ProviderSecretEnvironmentStatus = {
        serverId: target.serverId,
        kind: environment.kind,
        status: "pending",
      };
      const saved = record?.targets.find(
        (item) => item.serverId === target.serverId && item.providerId === target.providerId,
      );
      const failure = this.failures.get(`${definitionId}\0${target.serverId}`);
      if (target.excluded) {
        entry.status = "excluded";
        entry.message = failure;
      } else if (failure) {
        entry.status = "failed";
        entry.message = failure;
      } else if (saved?.gatewayWithdrawal) entry.message = "Withdrawing the previous gateway key";
      else if (!key) entry.message = "Enter a key for this model gateway";
      else if (current && saved?.applied) entry.status = "delivered";
      environments.push(entry);
    }
    return {
      definitionId,
      secrets: key
        ? [
            {
              name: GATEWAY_API_KEY_FIELD,
              updatedAt: key.updatedAt,
              source: key.source,
              last4: null,
            },
          ]
        : [],
      environments,
      conflicts: [],
      ready:
        key !== undefined &&
        environments.some((entry) => entry.status === "delivered") &&
        environments.every((entry) => entry.status === "delivered" || entry.status === "excluded"),
    };
  }

  private currentPolicy(record: SecretsRecord | undefined, policy: ProviderSecretsPolicy) {
    return this.ports.kind === "speech" || record?.policyRevision === policy.revision;
  }

  private withSpeechStatus(
    status: ProviderSecretsStatus,
    record: SecretsRecord | undefined,
  ): ProviderSecretsStatus {
    if (this.ports.kind !== "speech") return status;
    return {
      ...status,
      revision: record?.revision ?? 0,
      ready: status.ready && status.conflicts.length === 0,
    };
  }

  statuses(): ProviderSecretsStatus[] {
    return this.ports.definitions().map((definitionId) => this.status(definitionId));
  }

  set(definitionId: string, name: string, value: string): Promise<void> {
    return this.update(definitionId, { [name]: value });
  }

  clear(definitionId: string, name: string): Promise<void> {
    return this.update(definitionId, { [name]: null });
  }

  /** A key and its endpoint become one generation, never two intermediate deliveries. */
  update(definitionId: string, changes: Record<string, string | null>): Promise<void> {
    return this.updateMany([{ definitionId, changes }]);
  }

  revision(definitionId: string): number {
    return this.records.find((record) => record.definitionId === definitionId)?.revision ?? 0;
  }

  setGateway(definitionId: string, expectedSettingsRevision: number, value: string): Promise<void> {
    return this.enqueue(async () => {
      if (this.ports.kind !== "gateway" || !GatewaySecretValueSchema.safeParse(value).success)
        throw new ProviderSecretsDeliveryError();
      const policy = this.ports.policy(definitionId);
      if (expectedSettingsRevision !== policy.revision) throw new ProviderSecretsConflictError();
      if (policy.removed || !policy.gatewayAddress) throw new ProviderSecretsDeliveryError();
      const previous = this.record(definitionId);
      const sameAddress = previous?.gateway?.address === policy.gatewayAddress;
      const sameKey = previous?.secrets[GATEWAY_API_KEY_FIELD]?.value === value;
      if (sameAddress && sameKey && previous?.policyRevision === policy.revision) {
        // An explicit write at a newer settings revision is authoritative across an earlier edit.
        const binding = previous.gateway;
        const keyRevision =
          binding && binding.keyRevision !== expectedSettingsRevision
            ? expectedSettingsRevision
            : binding?.keyRevision;
        // Saving the same key again delivers the same generation again. A daemon restored
        // without its key file writes it back; one that still holds it changes nothing.
        const targets = previous.targets.map((target) =>
          target.applied && !target.excluded && !target.gatewayWithdrawal
            ? { ...target, applied: false }
            : target,
        );
        const updated = {
          ...previous,
          targets,
          ...(binding ? { gateway: { ...binding, keyRevision } } : {}),
        };
        this.commit(this.records.map((record) => (record === previous ? updated : record)));
        return;
      }
      const key = { value, updatedAt: this.ports.now().toISOString(), source: "owner" as const };
      const addressChanged = previous !== undefined && !sameAddress;
      this.replaceGatewayRecord(definitionId, policy, {
        key,
        keyRevision: expectedSettingsRevision,
        fenceRevision: addressChanged ? policy.revision : undefined,
      });
    });
  }

  /** A committed edit revokes even an old key for an address the owner has since reopened. */
  invalidateGatewayAddress(definitionId: string, committedSettingsRevision: number): Promise<void> {
    return this.enqueue(async () => {
      if (this.ports.kind !== "gateway") throw new ProviderSecretsDeliveryError();
      const policy = this.ports.policy(definitionId);
      if (committedSettingsRevision > policy.revision) throw new ProviderSecretsConflictError();
      const previous = this.record(definitionId);
      const sameSettingsEpoch = !previous || previous.policyRevision <= policy.revision;
      if (sameSettingsEpoch && (previous?.gateway?.fenceRevision ?? 0) >= committedSettingsRevision)
        return;
      const held = previous?.gateway;
      const keyRevision = held?.keyRevision;
      const key =
        sameSettingsEpoch &&
        held?.address === policy.gatewayAddress &&
        keyRevision !== undefined &&
        keyRevision >= committedSettingsRevision
          ? previous?.secrets[GATEWAY_API_KEY_FIELD]
          : undefined;
      this.replaceGatewayRecord(definitionId, policy, {
        key,
        keyRevision,
        fenceRevision: committedSettingsRevision,
      });
    });
  }

  gatewayAddressWithdrawalComplete(definitionId: string, serverId: string, providerId: string) {
    const record = this.record(definitionId);
    if (this.ports.kind !== "gateway" || !record?.gateway?.fenceRevision || this.persistenceFailed)
      return false;
    if (record.policyRevision !== this.ports.policy(definitionId).revision) return false;
    const target = record.targets.find(
      (item) => item.serverId === serverId && item.providerId === providerId,
    );
    return target !== undefined && !target.gatewayWithdrawal;
  }

  /** Validate all expected revisions before one durable commit of all changed sites. */
  updateMany(
    updates: Array<{
      definitionId: string;
      changes: Record<string, string | null>;
      expectedRevision?: number;
    }>,
  ): Promise<void> {
    return this.enqueue(async () => {
      if (this.ports.kind === "gateway") throw new ProviderSecretsDeliveryError();
      if (new Set(updates.map((update) => update.definitionId)).size !== updates.length)
        throw new ProviderSecretsDeliveryError();
      const replacements = updates.map(({ definitionId, changes, expectedRevision }) => {
        if (expectedRevision !== undefined && this.revision(definitionId) !== expectedRevision)
          throw new ProviderSecretsConflictError();
        if (Object.entries(changes).some(([name, value]) => !this.validName(name) || value === ""))
          throw new ProviderSecretsDeliveryError();
        const policy = this.ports.policy(definitionId);
        if (policy.removed && Object.values(changes).some((value) => value !== null))
          throw new ProviderSecretsDeliveryError();
        const record = this.records.find((item) => item.definitionId === definitionId);
        const secrets = structuredClone(record?.secrets ?? {});
        const cleared = new Set(record?.cleared ?? []);
        for (const [name, value] of Object.entries(changes)) {
          if (value === null) {
            delete secrets[name];
            if (this.ports.kind === "speech") cleared.add(name);
          } else {
            secrets[name] = { value, updatedAt: this.ports.now().toISOString(), source: "owner" };
            cleared.delete(name);
          }
        }
        return this.nextRecord(definitionId, policy, {
          secrets,
          conflicts: (record?.conflicts ?? []).filter((item) => !Object.hasOwn(changes, item.name)),
          ...(this.ports.kind === "speech" ? { cleared: [...cleared] } : {}),
        });
      });
      const ids = new Set(replacements.map((record) => record.definitionId));
      this.commit([
        ...this.records.filter((record) => !ids.has(record.definitionId)),
        ...replacements,
      ]);
    });
  }

  /** Network reads and deliveries run outside the state lock, so saves stay responsive. */
  reconcile(): Promise<void> {
    if (this.reconciliation) return this.reconciliation;
    const task = (async () => {
      if (this.persistenceFailed) throw new ProviderSecretsDeliveryError();
      await this.importExisting();
      await this.enqueue(async () => {
        for (const original of this.records) {
          const policy = this.ports.policy(original.definitionId);
          if (this.ports.kind === "gateway") {
            this.reconcileGatewayRecord(original, policy);
            continue;
          }
          if (
            (this.ports.kind !== "speech" && policy.revision !== original.policyRevision) ||
            (policy.removed && Object.keys(original.secrets).length > 0) ||
            (this.ports.kind === "speech" &&
              JSON.stringify(policy.targets) !==
                JSON.stringify(
                  original.targets
                    .filter((target) => !target.excluded)
                    .map(({ serverId, providerId, excluded }) => ({
                      serverId,
                      providerId,
                      excluded,
                    })),
                ))
          )
            this.replace(original.definitionId, policy, {
              secrets: policy.removed ? {} : original.secrets,
              conflicts: policy.removed ? [] : original.conflicts,
            });
        }
      });
      for (const record of this.records)
        for (const target of record.targets) await this.synchronizeTarget(record, target);
    })();
    this.reconciliation = task.finally(() => {
      this.reconciliation = null;
    });
    return this.reconciliation;
  }

  private validName(name: string): boolean {
    if (this.ports.kind === "gateway") return name === GATEWAY_API_KEY_FIELD;
    return this.ports.kind === "speech" ? isSpeechSecretField(name) : isProviderSecretName(name);
  }

  private async synchronizeTarget(record: SecretsRecord, target: SecretsRecord["targets"][number]) {
    const gateway = record.gateway !== undefined;
    const hasKey = !target.excluded && record.secrets[GATEWAY_API_KEY_FIELD] !== undefined;
    // Recheck an applied active generation. A restored daemon may have kept its receipt but lost
    // the private key file. The receiver only writes it when the exact record is missing.
    if (target.applied) {
      if (!gateway || !hasKey || !this.ports.gatewayKeyMissing) return;
      try {
        if (!(await this.ports.gatewayKeyMissing(target.serverId, target.providerId))) return;
      } catch {
        // An unreachable daemon has not reported a lost key. Its next observation can retry.
        return;
      }
    }
    await this.deliverTarget(record, target);
    if (!gateway || !hasKey || !target.gatewayWithdrawal) return;
    const latest = this.record(record.definitionId);
    const saved = latest?.targets.find(
      (item) => item.serverId === target.serverId && item.providerId === target.providerId,
    );
    if (latest?.revision === record.revision && saved && !saved.gatewayWithdrawal && !saved.applied)
      await this.deliverTarget(latest, saved);
  }

  private deliveryFor(
    record: SecretsRecord,
    target: SecretsRecord["targets"][number],
  ): ProviderSecretsDelivery {
    const scope = {
      installationId: this.ports.installationId,
      serverId: target.serverId,
      definitionId: record.definitionId,
      providerId: target.providerId,
      revision: record.revision,
      policyRevision: record.policyRevision,
    };
    if (this.ports.kind === "gateway") {
      const address = record.gateway?.address;
      const key = record.secrets[GATEWAY_API_KEY_FIELD]?.value;
      const deliversKey = !target.excluded && address && key;
      const beforeReplacement = Boolean(deliversKey && target.gatewayWithdrawal);
      return {
        ...scope,
        kind: "gateway",
        revision: beforeReplacement ? record.revision - 1 : record.revision,
        values: address && key && !target.excluded && !beforeReplacement ? { address, key } : {},
        overwrite: [],
      };
    }
    const values = target.excluded
      ? {}
      : Object.fromEntries(
          Object.entries(record.secrets).map(([name, item]) => [name, item.value]),
        );
    const overwrite = target.excluded
      ? []
      : Object.entries(record.secrets)
          .filter(([, item]) => item.source === "owner")
          .map(([name]) => name)
          .concat(record.cleared ?? [])
          .sort();
    return { ...scope, ...(this.ports.kind ? { kind: this.ports.kind } : {}), values, overwrite };
  }

  private async deliverTarget(record: SecretsRecord, target: SecretsRecord["targets"][number]) {
    // A key must never be paired with an unresolved endpoint in another environment.
    if (this.ports.kind === "speech" && record.conflicts.length > 0 && !target.excluded) return;
    const key = `${record.definitionId}\0${target.serverId}`;
    const label = this.ports.environment(target.serverId)?.label ?? "the environment";
    const delivery = this.deliveryFor(record, target);
    try {
      const receipt = await this.ports.deliver(delivery);
      if (!matchesDeliveryReceipt(delivery, receipt)) throw new ProviderSecretsDeliveryError();
      await this.enqueue(async () => {
        if (
          this.ports.kind !== "speech" &&
          this.ports.policy(record.definitionId).revision !== record.policyRevision
        )
          return;
        const next = structuredClone(this.records);
        const updated = next.find((item) => item.definitionId === record.definitionId);
        const saved = updated?.targets.find(
          (item) => item.serverId === target.serverId && item.providerId === target.providerId,
        );
        // A save during delivery starts a new generation that still needs its own delivery.
        if (!updated || !saved || updated.revision !== record.revision) return;
        if (delivery.kind === "gateway") {
          const intermediate = delivery.revision !== record.revision;
          // Reconciliation of an already applied gateway does not rewrite the private state.
          if (saved.gatewayWithdrawal || !saved.applied) {
            delete saved.gatewayWithdrawal;
            saved.applied = !intermediate;
            this.commit(next);
          }
        } else {
          saved.applied = true;
          saved.conflicts = receipt.conflicts.filter((name) =>
            Object.hasOwn(delivery.values, name),
          );
          this.commit(next);
        }
        this.failures.delete(key);
      });
    } catch (error) {
      if (
        delivery.kind === "gateway" &&
        this.record(record.definitionId)?.revision !== record.revision
      )
        return;
      // Offline environments retain pending delivery and retry the identical generation.
      this.failures.set(
        key,
        error instanceof ProviderSecretsUnsupportedError
          ? `Update ${label} to receive shared keys.`
          : `${label} has not received the current keys yet. Retrying.`,
      );
    }
  }

  /** Adopt values that exist in exactly one form across bound environments; report the rest. */
  private async importExisting() {
    if (this.ports.kind === "gateway") return;
    const pending = this.ports.definitions().filter((definitionId) => {
      const record = this.records.find((item) => item.definitionId === definitionId);
      return !record?.scanned;
    });
    if (pending.length === 0) return;
    const environments = new Map<string, EnvironmentProviders>();
    for (const definitionId of pending) {
      const policy = this.ports.policy(definitionId);
      if (policy.removed) continue;
      const observed = await this.observe(policy, environments);
      if (observed) await this.enqueue(async () => this.adopt(definitionId, observed));
    }
  }

  private adopt(definitionId: string, observed: Map<string, Map<string, string[]>>) {
    const record = this.records.find((item) => item.definitionId === definitionId);
    // A concurrent reconcile or removal may already have settled this definition.
    const policy = this.ports.policy(definitionId);
    if (record?.scanned || policy.removed) return;
    const secrets = structuredClone(record?.secrets ?? {});
    const conflicts = structuredClone(record?.conflicts ?? []);
    const updatedAt = this.ports.now().toISOString();
    for (const [name, values] of observed) {
      // Owner-set values always win over local copies.
      if (
        Object.hasOwn(secrets, name) ||
        record?.cleared?.includes(name) ||
        conflicts.some((item) => item.name === name)
      )
        continue;
      if (values.size === 1)
        secrets[name] = { value: [...values.keys()][0]!, updatedAt, source: "imported" };
      else conflicts.push({ name, serverIds: [...new Set([...values.values()].flat())].sort() });
    }
    // An endpoint has no authority until the matching key can also be adopted.
    if (this.ports.kind === "speech" && !secrets.apiKey && secrets.baseUrl?.source === "imported")
      delete secrets.baseUrl;
    this.replace(definitionId, policy, { secrets, conflicts, scanned: true });
  }

  /** Secret values per name and the environments holding each, or null if one is unreachable. */
  private async observe(policy: ProviderSecretsPolicy, cache: Map<string, EnvironmentProviders>) {
    const observed = new Map<string, Map<string, string[]>>();
    for (const target of policy.targets) {
      if (target.excluded || !this.ports.environment(target.serverId)) continue;
      let providers = cache.get(target.serverId);
      if (!providers) {
        try {
          providers = await this.ports.readEnvironment(target.serverId);
        } catch {
          return null;
        }
        cache.set(target.serverId, providers);
      }
      for (const [name, value] of Object.entries(providers[target.providerId] ?? {})) {
        if (!this.validName(name) || value.length === 0) continue;
        if (
          this.ports.kind === "speech" &&
          name === "baseUrl" &&
          !providers[target.providerId]?.apiKey
        )
          continue;
        const values = observed.get(name) ?? new Map<string, string[]>();
        values.set(value, [...(values.get(value) ?? []), target.serverId]);
        observed.set(name, values);
      }
    }
    return observed;
  }

  private reconcileGatewayRecord(previous: SecretsRecord, policy: ProviderSecretsPolicy) {
    const addressChanged = previous.gateway?.address !== (policy.gatewayAddress ?? null);
    const existing = previous.secrets[GATEWAY_API_KEY_FIELD];
    const targetExclusionChanged = policy.targets.some((target) => {
      const prior = previous.targets.find(
        (entry) => entry.serverId === target.serverId && entry.providerId === target.providerId,
      );
      return prior !== undefined && Boolean(prior.excluded) !== Boolean(target.excluded);
    });
    if (
      !addressChanged &&
      !targetExclusionChanged &&
      previous.policyRevision === policy.revision &&
      !(policy.removed && existing)
    )
      return;
    const keyRevision = previous.gateway?.keyRevision;
    this.replaceGatewayRecord(previous.definitionId, policy, {
      key: addressChanged || policy.removed ? undefined : existing,
      keyRevision: keyRevision === undefined ? undefined : Math.min(keyRevision, policy.revision),
      fenceRevision: addressChanged ? policy.revision : undefined,
    });
  }

  private replaceGatewayRecord(
    definitionId: string,
    policy: ProviderSecretsPolicy,
    change: { key?: z.infer<typeof SecretSchema>; keyRevision?: number; fenceRevision?: number },
  ) {
    const previous = this.record(definitionId);
    const secrets: SecretsRecord["secrets"] = {};
    if (change.key) secrets[GATEWAY_API_KEY_FIELD] = change.key;
    const next = this.nextRecord(definitionId, policy, { secrets, conflicts: [], scanned: true });
    // A migrated coordinator can lack this private file while the daemon retains a snapshot's
    // receipt. Start a fresh gateway generation above receipts from an older wall-clock epoch.
    if (!previous) next.revision = Math.max(next.revision, this.ports.now().getTime());
    if (!Number.isSafeInteger(next.revision)) throw new ProviderSecretsDeliveryError();
    // Snapshot restore can roll back shared settings revisions without rolling back this state.
    const priorFence =
      previous && previous.policyRevision <= policy.revision
        ? previous.gateway?.fenceRevision
        : undefined;
    const fenceRevision = change.fenceRevision ?? priorFence;
    next.gateway = {
      address: policy.gatewayAddress ?? null,
      ...(change.key && change.keyRevision !== undefined
        ? { keyRevision: change.keyRevision }
        : {}),
      ...(fenceRevision !== undefined ? { fenceRevision } : {}),
    };
    for (const target of next.targets) {
      const saved = previous?.targets.find(
        (item) => item.serverId === target.serverId && item.providerId === target.providerId,
      );
      if (change.fenceRevision !== undefined || saved?.gatewayWithdrawal) {
        target.gatewayWithdrawal = true;
        target.applied = false;
      }
    }
    // A receiver binds one payload to each revision. Reserve separate revisions for an empty
    // withdrawal followed by a new key on the same binding.
    if (change.key && next.targets.some((target) => target.gatewayWithdrawal && !target.excluded)) {
      next.revision += 1;
      if (!Number.isSafeInteger(next.revision)) throw new ProviderSecretsDeliveryError();
    }
    this.commit([...this.records.filter((item) => item.definitionId !== definitionId), next]);
  }

  private nextRecord(
    definitionId: string,
    policy: ProviderSecretsPolicy,
    change: Pick<SecretsRecord, "secrets" | "conflicts"> & {
      scanned?: boolean;
      cleared?: string[];
    },
  ): SecretsRecord {
    const previous = this.records.find((item) => item.definitionId === definitionId);
    const revision = (previous?.revision ?? 0) + 1;
    if (!Number.isSafeInteger(revision)) throw new ProviderSecretsDeliveryError();
    const cleared = change.cleared ?? previous?.cleared ?? [];
    const empty = Object.keys(change.secrets).length === 0 && cleared.length === 0;
    const targets = policy.targets.map((target) => {
      const saved = previous?.targets.find(
        (item) => item.serverId === target.serverId && item.providerId === target.providerId,
      );
      // Nothing was ever outstanding for this binding, so there is nothing to deliver or withdraw.
      const idle =
        empty &&
        (!previous || (Object.keys(previous.secrets).length === 0 && saved?.applied === true));
      return { ...target, applied: idle, conflicts: [] };
    });
    // Bindings that left the policy still need withdrawal of what they received.
    for (const saved of previous?.targets ?? [])
      if (
        !targets.some(
          (item) => item.serverId === saved.serverId && item.providerId === saved.providerId,
        ) &&
        !(saved.excluded && saved.applied) &&
        (Object.keys(previous!.secrets).length > 0 || !saved.applied)
      )
        targets.push({ ...saved, excluded: true, applied: false, conflicts: [] });
    return {
      definitionId,
      revision,
      ...this.recordScope(policy.revision, revision, cleared),
      scanned: change.scanned ?? previous?.scanned ?? false,
      secrets: change.secrets,
      conflicts: change.conflicts,
      targets,
    };
  }

  private recordScope(policyRevision: number, revision: number, cleared: string[]) {
    return this.ports.kind === "speech"
      ? { policyRevision: revision, cleared }
      : { policyRevision };
  }

  private replace(
    definitionId: string,
    policy: ProviderSecretsPolicy,
    change: Parameters<ProviderSecretsAuthority["nextRecord"]>[2],
  ) {
    const record = this.nextRecord(definitionId, policy, change);
    this.commit([...this.records.filter((item) => item.definitionId !== definitionId), record]);
  }

  private commit(next: ProviderSecretsState) {
    try {
      this.ports.persist(next);
    } catch {
      // A failed durable acknowledgement may follow a successful rename. Do not reuse its epoch.
      this.persistenceFailed = true;
      throw new ProviderSecretsDeliveryError();
    }
    this.records = next;
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const task = this.queue.then(() => {
      if (this.persistenceFailed) throw new ProviderSecretsDeliveryError();
      return operation();
    });
    this.queue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }
}

export class ProviderSecretsConflictError extends Error {
  constructor() {
    super("Settings changed on another client. Reload before saving again.");
  }
}
