export type GatewayEnvironmentStatus = { kind: "host" | "dev" } & (
  | { state: "ready"; modelCount: number }
  | {
      state:
        | "pending"
        | "key_missing"
        | "delivery_failed"
        | "key_rejected"
        | "unreachable"
        | "bad_answer"
        | "empty_catalog"
        | "update_required"
        | "excluded";
    }
);

/** An installation definition and its current delivery/catalog state. It carries no key. */
export interface GatewayAccount {
  definitionId: string;
  revision: number;
  name: string;
  address: string;
  plainHttp: boolean;
  models: readonly string[];
  hiddenModels: readonly string[];
  environments: readonly GatewayEnvironmentStatus[];
}

export type GatewayFormSnapshot =
  | { mode: "add"; creationId: string }
  | { mode: "update"; account: GatewayAccount };

type TestFailure =
  | "key_rejected"
  | "unreachable"
  | "bad_answer"
  | "refused"
  | "owner_required"
  | "update_required";
type SaveFailure = "conflict" | "owner_required" | "update_required" | "unconfirmed";

interface GatewayConnectionDraft {
  address: string;
  plainHttp: boolean;
  key: string;
}

type SaveInput = Omit<GatewayConnectionDraft, "key"> & {
  name: string;
  hiddenModels: string[];
} & (
    | { mode: "add"; creationId: string; key: string }
    | { mode: "update"; definitionId: string; expectedRevision: number; key?: string }
  );

/** The Settings transport implements these operations. Test uses only the typed key and never writes. */
export interface GatewayFormPorts {
  test(
    input: GatewayConnectionDraft,
  ): Promise<{ outcome: "ok"; models: readonly string[] } | { outcome: TestFailure }>;
  save(
    input: SaveInput,
  ): Promise<{ outcome: "saved"; account: GatewayAccount } | { outcome: SaveFailure }>;
}

export type GatewayFormIssue =
  | TestFailure
  | SaveFailure
  | "invalid_name"
  | "invalid_address"
  | "key_required"
  | "invalid_key"
  | "plain_http_consent_required"
  | "empty_catalog";

interface DraftFields {
  name: string;
  address: string;
  plainHttp: boolean;
  busy: "testing" | "saving" | null;
  issue: GatewayFormIssue | null;
}

export interface GatewayFormState extends DraftFields {
  keyRequired: boolean;
  plainHttpRequired: boolean;
  tested: boolean;
  canSave: boolean;
  models: ReadonlyArray<{ id: string; enabled: boolean }>;
  environments: readonly GatewayEnvironmentStatus[];
}

/** Match the gateway's model-list base: both endpoints append their own `/v1` path. */
function parseGatewayAddress(input: string) {
  const text = input.trim();
  if (!/^https?:\/\//iu.test(text) || /[?#]/u.test(text)) return null;
  try {
    const url = new URL(text);
    if (!url.hostname || url.username || url.password) return null;
    const pathname = url.pathname.replace(/\/+$/u, "").replace(/\/v1$/u, "").replace(/\/+$/u, "");
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    return {
      address: `${url.origin}${pathname}`,
      plainHttpRequired: url.protocol === "http:" && !loopback,
    };
  } catch {
    return null;
  }
}

const PRINTABLE_HEADER_VALUE = /^[\x21-\x7e]+$/u;

export function openGatewayForm(snapshot: GatewayFormSnapshot, ports: GatewayFormPorts) {
  const opened =
    snapshot.mode === "update"
      ? { ...snapshot, account: { ...snapshot.account } }
      : { ...snapshot };
  const account = opened.mode === "update" ? opened.account : undefined;
  const savedAddress = account ? parseGatewayAddress(account.address)?.address : undefined;
  const savedModels = account?.models ?? [];
  const environments = account?.environments ?? [];
  const hostNeedsKey = environments.some(
    (status) => status.kind === "host" && ["key_missing", "key_rejected"].includes(status.state),
  );
  const listeners = new Set<() => void>();
  let hiddenModels = new Set(account?.hiddenModels);
  let testedModels: readonly string[] | null = null;
  // Only the open editor holds the key. Its published state and account data are safe to inspect.
  let typedKey = "";
  let closed = false;
  let draft: DraftFields = {
    name: account?.name ?? "",
    address: account?.address ?? "",
    plainHttp: account?.plainHttp ?? false,
    busy: null,
    issue: null,
  };
  let state = deriveState();

  function deriveState(): GatewayFormState {
    const target = parseGatewayAddress(draft.address);
    // A saved gateway keeps its address: the owner removes it and adds it again to change it.
    const sameAddress = account !== undefined || Boolean(target && target.address === savedAddress);
    const plainHttpRequired = target?.plainHttpRequired ?? false;
    const keyRequired = !sameAddress || hostNeedsKey || (plainHttpRequired && !account?.plainHttp);
    const tested = Boolean(testedModels?.length);
    const modelIds = testedModels ?? (sameAddress ? savedModels : []);
    const models = modelIds.map((id) => ({ id, enabled: !hiddenModels.has(id) }));
    return {
      ...draft,
      keyRequired,
      plainHttpRequired,
      tested,
      models,
      environments,
      canSave:
        canEdit() &&
        Boolean(target && validName() && (!plainHttpRequired || draft.plainHttp)) &&
        (typedKey ? tested : !keyRequired) &&
        (models.length === 0 || models.some((model) => model.enabled)),
    };
  }

  function validName() {
    const length = draft.name.trim().length;
    return length > 0 && length <= 100;
  }

  function publish(next: Partial<DraftFields>) {
    if (closed) return;
    draft = { ...draft, ...next };
    state = deriveState();
    for (const listener of listeners) listener();
  }

  function canEdit() {
    return !closed && draft.busy === null && draft.issue !== "conflict";
  }

  function close() {
    typedKey = "";
    closed = true;
    listeners.clear();
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close,
    setName(name: string) {
      if (canEdit()) publish({ name, issue: null });
    },
    setAddress(address: string): boolean {
      if (account || !canEdit() || address === draft.address) return false;
      const target = parseGatewayAddress(address);
      if (target && target.address === parseGatewayAddress(draft.address)?.address) {
        publish({ address, issue: null });
        return false;
      }
      const clearedKey = Boolean(typedKey);
      typedKey = "";
      testedModels = null;
      hiddenModels = new Set();
      publish({ address, plainHttp: false, issue: null });
      return clearedKey;
    },
    setKey(value: string) {
      if (!canEdit() || value.trim() === typedKey) return;
      typedKey = value.trim();
      testedModels = null;
      publish({ issue: null });
    },
    setPlainHttp(plainHttp: boolean) {
      if (account || !canEdit() || !state.plainHttpRequired || plainHttp === draft.plainHttp)
        return;
      testedModels = null;
      publish({ plainHttp, issue: null });
    },
    toggleModel(id: string) {
      if (!canEdit() || !state.models.some((model) => model.id === id)) return;
      if (!hiddenModels.delete(id)) hiddenModels.add(id);
      publish({ issue: null });
    },
    async test() {
      if (!canEdit()) return;
      const target = parseGatewayAddress(draft.address);
      if (!validName()) return publish({ issue: "invalid_name" });
      if (!target) return publish({ issue: "invalid_address" });
      if (target.plainHttpRequired && !draft.plainHttp)
        return publish({ issue: "plain_http_consent_required" });
      if (!typedKey) return publish({ issue: "key_required" });
      if (!PRINTABLE_HEADER_VALUE.test(typedKey)) return publish({ issue: "invalid_key" });
      testedModels = null;
      publish({ busy: "testing", issue: null });
      try {
        const result = await ports.test({
          address: target.address,
          plainHttp: target.plainHttpRequired && draft.plainHttp,
          key: typedKey,
        });
        if (closed) return;
        if (result.outcome !== "ok") return publish({ busy: null, issue: result.outcome });
        testedModels = [...new Set(result.models)];
        publish({ busy: null, issue: testedModels.length ? null : "empty_catalog" });
      } catch {
        publish({ busy: null, issue: "unreachable" });
      }
    },
    async save(): Promise<GatewayAccount | null> {
      if (closed || !state.canSave) return null;
      const target = parseGatewayAddress(draft.address);
      if (!target) return null;
      const fields = {
        name: draft.name.trim(),
        address: target.address,
        plainHttp: target.plainHttpRequired && draft.plainHttp,
        hiddenModels: [...hiddenModels],
      };
      const request: SaveInput =
        opened.mode === "update"
          ? {
              ...fields,
              mode: "update",
              definitionId: opened.account.definitionId,
              expectedRevision: opened.account.revision,
              ...(typedKey ? { key: typedKey } : {}),
            }
          : {
              ...fields,
              mode: "add",
              creationId: opened.creationId,
              key: typedKey,
            };
      publish({ busy: "saving", issue: null });
      try {
        const result = await ports.save(request);
        if (closed) return null;
        if (result.outcome === "saved") {
          close();
          return result.account;
        }
        publish({ busy: null, issue: result.outcome });
      } catch {
        publish({ busy: null, issue: "unconfirmed" });
      }
      return null;
    },
  };
}
