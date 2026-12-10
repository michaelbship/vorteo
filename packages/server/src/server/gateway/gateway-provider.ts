import type { AgentMode, AgentModelDefinition, ProviderCatalog } from "../agent/agent-sdk-types.js";
import type { GatewayFailure } from "./gateway-source.js";

const FAILURE_CODES: Record<GatewayFailure, string> = {
  unreachable: "gateway_unreachable",
  key_rejected: "gateway_key_rejected",
  bad_answer: "gateway_bad_answer",
  refused: "gateway_plain_http_refused",
  key_missing: "gateway_key_missing",
  key_store_unusable: "gateway_key_store_unusable",
};

/** English for clients that do not read `errorCode`; newer clients show their own text. */
const FAILURE_MESSAGES: Record<GatewayFailure, string> = {
  unreachable: "The gateway could not be reached from this host",
  key_rejected: "The gateway rejected this account's key",
  bad_answer: "The gateway's answer could not be read",
  refused:
    "This gateway's address is plain http on another machine, which this account does not allow",
  key_missing: "This account's key is not on this host",
  key_store_unusable:
    "This host's key folder cannot be used: check that it belongs to this user and only it can open it",
};

type LastCatalog = Pick<ProviderCatalog, "models" | "modes">;

/** A gateway account's refresh failed. Carries a stable code and what the entry should still show. */
export class GatewayCatalogError extends Error {
  /** Read by the provider snapshot as the entry's `errorCode`. */
  readonly providerErrorCode: string;
  /** From the last good answer. Not enumerable, so a logged error carries no model ids. */
  declare readonly lastCatalog: LastCatalog | null;

  constructor(failure: GatewayFailure, lastCatalog: LastCatalog | null) {
    super(FAILURE_MESSAGES[failure]);
    this.name = "GatewayCatalogError";
    this.providerErrorCode = FAILURE_CODES[failure];
    Object.defineProperty(this, "lastCatalog", { value: lastCatalog, enumerable: false });
  }
}

/** What a failed refresh adds to an entry beside its `error`: a stable code and the last lists. */
export function providerFailureDetail(error: unknown): {
  errorCode?: string;
  models?: AgentModelDefinition[];
  modes?: AgentMode[];
} {
  if (!(error instanceof GatewayCatalogError)) return {};
  const last = error.lastCatalog;
  return {
    errorCode: error.providerErrorCode,
    ...(last ? { models: last.models, modes: last.modes } : {}),
  };
}
