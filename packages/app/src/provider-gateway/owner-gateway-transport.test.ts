import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import type { InstallationSettingsUpdate } from "@getpaseo/protocol/installation-settings";
import { describe, expect, it, vi } from "vitest";
import type { GatewayAwareInstallationSettings } from "@/execution-installation/settings";
import {
  createManagedGatewayAdapter,
  GATEWAY_SETTINGS_READER_HEADERS,
} from "./managed-gateway-adapter";
import { createGatewayOwnerTransport } from "./owner-gateway-transport";

vi.mock("@/execution-installation/settings", () => ({
  InstallationSettingsConflictError: class extends Error {},
  requestInstallationSettings: vi.fn(),
}));
vi.mock("@/execution-installation/client", () => ({ OwnerAccessExpired: class extends Error {} }));

const creationId = "f63f9cf5-6156-443a-b1d1-cb112560b214";
const definitionId = `managed/${creationId}`;
const binding = `gateway-account-${creationId}`;
const address = "https://models.example.test";
const key = "synthetic-gateway-key";
const direct = {
  id: "claude",
  providerType: "claude",
  bindings: { mac: "claude" },
  policy: { label: "Direct" },
} satisfies InstallationProvider;
const draft = {
  mode: "add",
  creationId,
  name: "Example gateway",
  address,
  plainHttp: false,
  hiddenModels: [],
} as const;

function snapshot(
  revision: number,
  providerDefinitions: InstallationProvider[] = [direct],
): GatewayAwareInstallationSettings {
  return {
    version: 1,
    revision,
    gatewayAccountsSupported: true,
    sources: {},
    settings: {
      providerDefinitions,
      mcp: { injectIntoAgents: false },
      appendSystemPrompt: "",
      autoArchiveAfterMerge: false,
      enableTerminalAgentHooks: false,
      metadataGeneration: { providers: [] },
      pluginsEnabled: false,
      terminalProfiles: [],
      resourceExclusions: {},
    },
  };
}

type Runtime = Parameters<
  typeof createGatewayOwnerTransport
>[0]["runtimes"] extends () => readonly (infer R)[]
  ? R
  : never;
const hostRuntime: Runtime = { serverId: "mac", kind: "host", supported: true, entries: undefined };

function setup(runtimes: () => readonly Runtime[] = () => [hostRuntime]) {
  let current = snapshot(18);
  const read = vi.fn(async () => current);
  const save = vi.fn(async (update: InstallationSettingsUpdate) => {
    current = snapshot(23, update.settings.providerDefinitions);
    return current;
  });
  const send = vi.fn<typeof fetch>();
  const transport = createGatewayOwnerTransport({
    read,
    save,
    fetch: send,
    runtimes,
  });
  const adapter = createManagedGatewayAdapter(
    () => ({ ownerUnlocked: true, coordinatorSupported: true, hostSupported: true }),
    transport,
  );
  return { adapter, send, save, transport, current: () => current };
}

describe("managed gateway owner endpoints", () => {
  it("posts Test to the Host bridge without changing shared settings or delivering a secret", async () => {
    const { adapter, send, save } = setup();
    send.mockResolvedValueOnce(Response.json({ outcome: "ok", models: ["synthetic-model"] }));
    await expect(adapter.ports.test({ address, key, plainHttp: false })).resolves.toEqual({
      outcome: "ok",
      models: ["synthetic-model"],
    });
    expect(send).toHaveBeenCalledExactlyOnceWith(
      "/api/installation/owner/gateway/test",
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
        redirect: "error",
        cache: "no-store",
        body: JSON.stringify({ address, key, plainHttp: false }),
      }),
    );
    expect(save).not.toHaveBeenCalled();
  });

  it("maps a bridge upgrade and malformed answer to fixed outcomes", async () => {
    const { adapter, send } = setup();
    send.mockResolvedValueOnce(Response.json({ outcome: "update_required" }, { status: 409 }));
    send.mockResolvedValueOnce(Response.json({ outcome: "unknown" }));
    await expect(adapter.ports.test({ address, key, plainHttp: false })).resolves.toEqual({
      outcome: "update_required",
    });
    await expect(adapter.ports.test({ address, key, plainHttp: false })).resolves.toEqual({
      outcome: "bad_answer",
    });
  });

  it("preserves direct providers and retries only gateway key delivery at the confirmed revision", async () => {
    const { adapter, save, send } = setup();
    send.mockResolvedValueOnce(new Response(null, { status: 503 }));
    send.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(adapter.ports.save({ ...draft, hiddenModels: [], key })).resolves.toEqual({
      outcome: "unconfirmed",
    });
    await expect(adapter.ports.save({ ...draft, hiddenModels: [], key })).resolves.toMatchObject({
      outcome: "saved",
      account: { definitionId, revision: 23, environments: [{ kind: "host", state: "pending" }] },
    });
    expect(save).toHaveBeenCalledExactlyOnceWith({
      expectedRevision: 18,
      settings: {
        providerDefinitions: [
          direct,
          {
            id: definitionId,
            providerType: "claude",
            accountSetup: { provider: "gateway", creationId, address },
            bindings: { mac: binding },
            policy: { label: draft.name },
          },
        ],
      },
    });
    expect(send).toHaveBeenCalledTimes(2);
    for (const [path, request] of send.mock.calls) {
      expect(path).toBe("/api/installation/owner/provider-secrets/set");
      expect(request?.body).toBe(
        JSON.stringify({ kind: "gateway", definitionId, expectedRevision: 23, value: key }),
      );
    }
  });

  it("leaves an older Dev unbound and showing update required, then binds it once updated", async () => {
    const dev: Runtime = { serverId: "dev", kind: "dev", supported: false, entries: undefined };
    const { adapter, current, send } = setup(() => [hostRuntime, dev]);
    send.mockImplementation(async () => new Response(null, { status: 204 }));
    await expect(adapter.ports.save({ ...draft, hiddenModels: [], key })).resolves.toMatchObject({
      outcome: "saved",
      account: {
        environments: [
          { kind: "host", state: "pending" },
          { kind: "dev", state: "update_required" },
        ],
      },
    });
    const saved = () => current().settings!.providerDefinitions!.find((p) => p.id === definitionId);
    expect(saved()?.bindings).toEqual({ mac: binding });

    dev.supported = true;
    await expect(
      adapter.ports.save({
        mode: "update",
        definitionId,
        expectedRevision: 23,
        name: draft.name,
        address,
        plainHttp: false,
        hiddenModels: [],
      }),
    ).resolves.toMatchObject({ outcome: "saved" });
    expect(saved()?.bindings).toEqual({ mac: binding, dev: binding });
  });

  it("recognizes a committed creation and refuses an update through a stale revision", async () => {
    const { save, transport } = setup();
    const input = {
      definitionId,
      draft: { ...draft, hiddenModels: [] },
      headers: GATEWAY_SETTINGS_READER_HEADERS,
    };
    await expect(transport.patchAccount(input)).resolves.toMatchObject({ outcome: "saved" });
    await expect(transport.patchAccount(input)).resolves.toMatchObject({ outcome: "saved" });
    await expect(
      transport.patchAccount({
        ...input,
        draft: {
          mode: "update",
          definitionId,
          expectedRevision: 18,
          name: "New name",
          address,
          plainHttp: false,
          hiddenModels: [],
        },
      }),
    ).resolves.toEqual({ outcome: "conflict" });
    expect(save).toHaveBeenCalledTimes(1);
  });
  it("removes a gateway through the revision-checked settings save, then adds it again at a new address", async () => {
    const { adapter, current, save, send } = setup();
    send.mockImplementation(async () => new Response(null, { status: 204 }));
    await expect(adapter.ports.save({ ...draft, hiddenModels: [], key })).resolves.toMatchObject({
      outcome: "saved",
    });
    const saved = current().settings!.providerDefinitions!.find((p) => p.id === definitionId)!;

    // A revision older than the one the owner looked at is refused, and nothing is saved.
    await expect(adapter.remove({ definitionId, revision: 18 })).resolves.toEqual({
      outcome: "conflict",
    });
    expect(save).toHaveBeenCalledTimes(1);

    await expect(adapter.remove({ definitionId, revision: 23 })).resolves.toEqual({
      outcome: "removed",
    });
    expect(save).toHaveBeenLastCalledWith({
      expectedRevision: 23,
      settings: { providerDefinitions: [direct, { ...saved, removed: true }] },
    });
    // Removing again changes nothing.
    await expect(adapter.remove({ definitionId, revision: 23 })).resolves.toEqual({
      outcome: "removed",
    });
    expect(save).toHaveBeenCalledTimes(2);

    const nextCreation = "0b8f8a0e-3c1e-4f55-9a52-1f1f6b0f4e7a";
    await expect(
      adapter.ports.save({
        ...draft,
        creationId: nextCreation,
        address: "https://new-models.example.test",
        hiddenModels: [],
        key,
      }),
    ).resolves.toMatchObject({ outcome: "saved" });
    expect(current().settings!.providerDefinitions!.map((p) => [p.id, p.removed ?? false])).toEqual(
      [
        [direct.id, false],
        [definitionId, true],
        [`managed/${nextCreation}`, false],
      ],
    );
  });
});
