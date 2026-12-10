import type { GatewayAccount, GatewayEnvironmentStatus, GatewayFormPorts } from "./gateway-form";

export const GATEWAY_SETTINGS_READER_HEADERS = { "X-Vorteo-Gateway-Accounts": "1" } as const;

/**
 * COMPAT(gatewayDefinitionsPaused): added 2026-12-10. The coordinator answers an aware settings
 * read with this header while its saved gateways are paused, because their definitions file could
 * not be read when it started. Nothing is stored: an older app ignores the header, and an older
 * coordinator never sends it.
 */
export const GATEWAY_DEFINITIONS_PAUSED_HEADER = "X-Vorteo-Gateway-Definitions-Unavailable";

export function gatewayDefinitionsPaused(headers: Pick<Headers, "get">): boolean {
  return (
    supportsManagedGatewaySettings(headers) &&
    headers.get(GATEWAY_DEFINITIONS_PAUSED_HEADER) === "1"
  );
}

export function supportsManagedGatewaySettings(headers: Pick<Headers, "get">): boolean {
  return (
    headers.get("X-Vorteo-Gateway-Accounts") ===
    GATEWAY_SETTINGS_READER_HEADERS["X-Vorteo-Gateway-Accounts"]
  );
}

export interface ManagedGatewaySupport {
  ownerUnlocked: boolean;
  coordinatorSupported: boolean;
  hostSupported: boolean;
}

type Unavailable = "owner_required" | "update_required";

type GatewayCatalog =
  | { outcome: "ok"; models: readonly string[] }
  | { outcome: "pending" | "key_rejected" | "unreachable" | "bad_answer" };

interface ManagedGatewayEnvironment {
  kind: GatewayEnvironmentStatus["kind"];
  supported: boolean;
  excluded: boolean;
  key: "pending" | "key_missing" | "key_rejected" | "delivery_failed" | "delivered";
  catalog: GatewayCatalog;
}

export interface ManagedGatewayReadback {
  /** The revision belongs to the shared settings snapshot. */
  definition: Omit<GatewayAccount, "models" | "environments">;
  environments: readonly ManagedGatewayEnvironment[];
}

type TestInput = Parameters<GatewayFormPorts["test"]>[0];
type TestReply = Awaited<ReturnType<GatewayFormPorts["test"]>>;
type FormSaveInput = Parameters<GatewayFormPorts["save"]>[0];
type FormSaveReply = Awaited<ReturnType<GatewayFormPorts["save"]>>;
type SaveFailure = Exclude<FormSaveReply, { outcome: "saved" }>;
type DefinitionDraft =
  | Omit<Extract<FormSaveInput, { mode: "add" }>, "key">
  | Omit<Extract<FormSaveInput, { mode: "update" }>, "key">;

interface ReadFailure {
  outcome: Unavailable | "not_found" | "unreachable";
}
type ReadResult = { outcome: "ok"; account: GatewayAccount } | ReadFailure;

/** The owner transport owns HTTP and schema decoding. The fixture supplies this same seam. */
export interface ManagedGatewayTransport {
  readAccount(input: {
    definitionId: string;
    headers: typeof GATEWAY_SETTINGS_READER_HEADERS;
  }): Promise<{ outcome: "ok"; connection: ManagedGatewayReadback } | ReadFailure>;
  testConnection(input: TestInput): Promise<TestReply>;
  patchAccount(input: {
    definitionId: string;
    draft: DefinitionDraft;
    headers: typeof GATEWAY_SETTINGS_READER_HEADERS;
  }): Promise<{ outcome: "saved"; connection: ManagedGatewayReadback } | SaveFailure>;
  setKey(input: {
    kind: "gateway";
    definitionId: string;
    expectedRevision: number;
    value: string;
  }): Promise<{ outcome: "saved" } | SaveFailure>;
}

function environmentStatus(
  environment: ManagedGatewayEnvironment,
  hidden: ReadonlySet<string>,
): GatewayEnvironmentStatus {
  const { kind, supported, excluded, key, catalog } = environment;
  if (excluded) return { kind, state: "excluded" };
  if (!supported) return { kind, state: "update_required" };
  if (key !== "delivered") return { kind, state: key };
  if (catalog.outcome !== "ok") return { kind, state: catalog.outcome };
  const modelCount = new Set(catalog.models.filter((id) => !hidden.has(id))).size;
  if (modelCount === 0) return { kind, state: "empty_catalog" };
  return { kind, state: "ready", modelCount };
}

export function gatewayAccount({
  definition,
  environments,
}: ManagedGatewayReadback): GatewayAccount {
  const { definitionId, revision, name, address, plainHttp, hiddenModels } = definition;
  const hidden = new Set(hiddenModels);
  const host = environments.find((entry) => entry.kind === "host");
  const models =
    host?.supported && !host.excluded && host.key === "delivered" && host.catalog.outcome === "ok"
      ? [...new Set(host.catalog.models)]
      : [];
  return {
    definitionId,
    revision,
    name,
    address,
    plainHttp,
    hiddenModels,
    models,
    environments: environments.map((entry) => environmentStatus(entry, hidden)),
  };
}

function pendingDeliveryAccount(connection: ManagedGatewayReadback): GatewayAccount {
  return gatewayAccount({
    ...connection,
    environments: connection.environments.map((entry) => ({
      ...entry,
      key: "pending",
      catalog: { outcome: "pending" },
    })),
  });
}

export function createManagedGatewayAdapter(
  readSupport: () => ManagedGatewaySupport,
  transport: ManagedGatewayTransport,
) {
  // A lost key reply can be retried against this exact settings revision. Keep metadata only.
  let pendingKey: { fingerprint: string; connection: ManagedGatewayReadback } | undefined;

  function availability(): "ready" | Unavailable {
    const support = readSupport();
    if (!support.ownerUnlocked) return "owner_required";
    if (!support.coordinatorSupported || !support.hostSupported) return "update_required";
    return "ready";
  }

  async function readAccount(definitionId: string): Promise<ReadResult> {
    const available = availability();
    if (available !== "ready") return { outcome: available };
    try {
      const result = await transport.readAccount({
        definitionId,
        headers: GATEWAY_SETTINGS_READER_HEADERS,
      });
      if (result.outcome !== "ok") return result;
      if (result.connection.definition.definitionId !== definitionId)
        return { outcome: "not_found" };
      return { outcome: "ok", account: gatewayAccount(result.connection) };
    } catch {
      return { outcome: "unreachable" };
    }
  }

  async function save(input: FormSaveInput): Promise<FormSaveReply> {
    const available = availability();
    if (available !== "ready") return { outcome: available };
    const { key, ...draft } = input;
    const definitionId = input.mode === "add" ? `managed/${input.creationId}` : input.definitionId;
    const fingerprint = JSON.stringify(draft);
    try {
      let connection = pendingKey?.fingerprint === fingerprint ? pendingKey.connection : undefined;
      if (!connection) {
        const result = await transport.patchAccount({
          definitionId,
          draft,
          headers: GATEWAY_SETTINGS_READER_HEADERS,
        });
        if (result.outcome !== "saved") return result;
        connection = result.connection;
      }
      const authoritative = connection.definition;
      if (authoritative.definitionId !== definitionId || authoritative.address !== draft.address)
        return { outcome: "conflict" };
      if (!key) return { outcome: "saved", account: gatewayAccount(connection) };

      pendingKey = { fingerprint, connection };
      const current = availability();
      if (current !== "ready") return { outcome: current };
      const delivered = await transport.setKey({
        kind: "gateway",
        definitionId,
        expectedRevision: authoritative.revision,
        value: key,
      });
      if (delivered.outcome !== "saved") {
        if (delivered.outcome === "conflict") pendingKey = undefined;
        return delivered;
      }
      pendingKey = undefined;
      const refreshed = await readAccount(definitionId);
      return {
        outcome: "saved",
        account:
          refreshed.outcome === "ok" ? refreshed.account : pendingDeliveryAccount(connection),
      };
    } catch {
      return { outcome: "unconfirmed" };
    }
  }

  const ports: GatewayFormPorts = {
    async test(input) {
      const available = availability();
      if (available !== "ready") return { outcome: available };
      try {
        return await transport.testConnection(input);
      } catch {
        return { outcome: "unreachable" };
      }
    },
    save,
  };
  return { availability, readAccount, ports };
}
