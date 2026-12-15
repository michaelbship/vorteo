import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { ProviderGatewaySchema } from "@getpaseo/protocol/provider-config";
import { GatewayAccountCreateRequestSchema } from "@getpaseo/protocol/provider-login";
import type { DaemonConfigStore } from "../../daemon-config-store.js";
import { gatewayAddressAllowed } from "../../gateway/gateway-address.js";
import { normalizeGatewayAddress } from "../../gateway/gateway-client.js";
import { gatewayAccountsDirectory } from "../../gateway/gateway-entry.js";
import type { HostKeyStore } from "../../host-keys/host-key-store.js";
import type { InstallationSettingsAdmission } from "../settings/admission.js";
import { readClaudeSetupFile, writeClaudeSetupFile } from "./claude-setup-file.js";
import {
  ProviderSecretsDeliveryError,
  providerSecretsDeliveryDigest,
  type GatewayKeyDelivery,
  type ProviderSecretsReceipt,
} from "./provider-secrets-delivery.js";

const GatewaySetupSchema = GatewayAccountCreateRequestSchema.pick({
  creationId: true,
  address: true,
  plainHttp: true,
}).extend({ provider: z.literal("gateway") });

function gatewayDefinitionForDelivery(
  settings: InstallationSettingsAdmission["settings"],
  delivery: GatewayKeyDelivery,
) {
  const { providerId, serverId, definitionId } = delivery;
  const [definition, duplicate] =
    settings.providerDefinitions?.filter((item) => item.bindings[serverId] === providerId) ?? [];
  if (
    !definition ||
    duplicate ||
    definition.id !== definitionId ||
    definition.providerType !== "claude"
  )
    return undefined;
  const setup = GatewaySetupSchema.safeParse(definition.accountSetup);
  if (!setup.success || providerId !== `gateway-account-${setup.data.creationId}`) return undefined;
  return { definition, setup: setup.data };
}

const GatewayDeliveryJournalSchema = z.strictObject({
  installationId: z.string().uuid(),
  serverId: z.string().min(1),
  definitionId: z.string().min(1),
  providerId: z.string().min(1),
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});
type GatewayDeliveryJournal = z.infer<typeof GatewayDeliveryJournalSchema>;

interface GatewayKeyDeliveryOptions {
  paseoHome: string;
  store: Pick<DaemonConfigStore, "get" | "readInstallationSettingsAuthority">;
  keys: HostKeyStore;
}

interface GatewayKeyDeliveryResult {
  receipt: ProviderSecretsReceipt;
  changed: boolean;
}

/** Serializes admission, key writes and receipts with withdrawals for each local binding. */
export class GatewayKeyDeliveryService {
  private readonly lanes = new Map<string, Promise<void>>();

  constructor(private readonly options: GatewayKeyDeliveryOptions) {}

  apply(delivery: GatewayKeyDelivery): Promise<GatewayKeyDeliveryResult> {
    const { providerId } = delivery;
    const previous = this.lanes.get(providerId) ?? Promise.resolve();
    const result = previous.then(() => this.deliver(delivery));
    const lane = result.then(
      () => undefined,
      () => undefined,
    );
    this.lanes.set(providerId, lane);
    void lane.finally(() => {
      if (this.lanes.get(providerId) === lane) this.lanes.delete(providerId);
    });
    return result;
  }

  private async authorize(delivery: GatewayKeyDelivery, previous: GatewayDeliveryJournal | null) {
    const { serverId, definitionId } = delivery;
    const authority = await this.options.store.readInstallationSettingsAuthority();
    if (
      !authority ||
      authority.installationId !== delivery.installationId ||
      authority.serverId !== serverId ||
      authority.revision !== delivery.policyRevision
    )
      throw new ProviderSecretsDeliveryError();

    const match = gatewayDefinitionForDelivery(authority.settings, delivery);
    if (delivery.values.key === undefined) {
      // Legacy Dev containers never receive gateway definitions in admission; a stale Dev
      // binding that never received a key still accepts keyless withdrawal as a clean no-op.
      if (
        authority.environment === "container" &&
        delivery.providerId.startsWith("gateway-account-")
      ) {
        return;
      }
      // A generation that wrote a copy can withdraw it after its binding disappears from policy.
      if (!match && !previous) throw new ProviderSecretsDeliveryError();
      return;
    }

    if (authority.environment !== "host") throw new ProviderSecretsDeliveryError();

    const exclusions = authority.settings.resourceExclusions[serverId]?.providerIds ?? [];
    if (
      !match ||
      match.definition.removed ||
      match.definition.policy.enabled === false ||
      exclusions.includes(definitionId)
    )
      throw new ProviderSecretsDeliveryError();

    this.assertLocalBinding(delivery, match.setup);
  }

  private assertLocalBinding(
    delivery: GatewayKeyDelivery,
    setup: z.infer<typeof GatewaySetupSchema>,
  ) {
    const { providerId } = delivery;
    const provider = this.options.store.get().providers[providerId];
    const gateway = ProviderGatewaySchema.safeParse(provider?.gateway);
    const env = z.record(z.string(), z.string()).safeParse(provider?.env);
    const address = normalizeGatewayAddress(setup.address);
    const plainHttp = setup.plainHttp === true;
    const home = join(gatewayAccountsDirectory(this.options.paseoHome), providerId);
    if (
      !address ||
      address !== delivery.values.address ||
      !gatewayAddressAllowed(address, plainHttp) ||
      !provider ||
      provider.removed ||
      provider.enabled === false ||
      provider.extends !== "claude" ||
      !gateway.success ||
      (gateway.data.plainHttp === true) !== plainHttp ||
      !env.success ||
      env.data.ANTHROPIC_BASE_URL !== address ||
      env.data.CLAUDE_CONFIG_DIR !== home
    )
      throw new ProviderSecretsDeliveryError();
  }

  private async deliver(delivery: GatewayKeyDelivery): Promise<GatewayKeyDeliveryResult> {
    const { values, overwrite: _overwrite, ...scope } = delivery;
    const { installationId, serverId, definitionId, providerId, revision } = scope;
    const digest = providerSecretsDeliveryDigest(delivery);
    const name = createHash("sha256").update(providerId).digest("hex");
    const journal = join(this.options.paseoHome, "gateway-key-deliveries", `${name}.json`);
    const record = readClaudeSetupFile(journal);
    const previous = record === null ? null : GatewayDeliveryJournalSchema.parse(record);
    if (
      previous &&
      (previous.installationId !== installationId ||
        previous.serverId !== serverId ||
        previous.definitionId !== definitionId ||
        previous.providerId !== providerId ||
        previous.revision > revision ||
        (previous.revision === revision && previous.digest !== digest))
    )
      throw new ProviderSecretsDeliveryError();

    await this.authorize(delivery, previous);
    // Fence older revisions before changing the key, even if the final admission check fails.
    if (previous?.revision !== revision)
      writeClaudeSetupFile(journal, {
        installationId,
        serverId,
        definitionId,
        providerId,
        revision,
        digest,
      });

    let wroteKey = false;
    if (values.key === undefined) {
      await this.options.keys.remove(providerId);
    } else {
      // An earlier receipt can survive a restore that omitted the private key folder.
      const current = await this.options.keys.keyFor(providerId, values.address);
      if (current.outcome !== "ok" || current.key !== values.key) {
        await this.options.keys.save(providerId, values);
        wroteKey = true;
      }
    }

    try {
      await this.authorize(delivery, previous);
    } catch (error) {
      // Stay in the lane until cleanup finishes so a failed write cannot delete its successor.
      if (wroteKey) await this.options.keys.remove(providerId);
      throw error;
    }

    return {
      receipt: { ...scope, digest, phase: "applied", conflicts: [] },
      changed: wroteKey || values.key === undefined,
    };
  }
}
