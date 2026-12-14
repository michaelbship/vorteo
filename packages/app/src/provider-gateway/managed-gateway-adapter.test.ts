import { expect, test, vi } from "vitest";
import {
  createManagedGatewayAdapter,
  GATEWAY_DEFINITIONS_PAUSED_HEADER,
  gatewayDefinitionsPaused,
  supportsManagedGatewaySettings,
  type ManagedGatewayReadback,
  type ManagedGatewayTransport,
  gatewaySectionActions,
} from "./managed-gateway-adapter";

const definitionId = "fixture-definition";
const address = "https://gateway.example.test";
const key = "fixture-managed-key";
const metadata = {
  name: "Fixture gateway",
  address,
  plainHttp: false,
  hiddenModels: ["hidden-model"],
};
const add = { ...metadata, mode: "add" as const, creationId: "fixture-creation", key };
const update = { ...metadata, mode: "update" as const, definitionId, expectedRevision: 5 };
const connection: ManagedGatewayReadback = {
  definition: { definitionId, revision: 5, ...metadata },
  environments: [
    {
      kind: "host",
      supported: true,
      excluded: false,
      key: "delivered",
      catalog: { outcome: "ok", models: ["visible-model", "hidden-model", "visible-model"] },
    },
    {
      kind: "dev",
      supported: false,
      excluded: false,
      key: "pending",
      catalog: { outcome: "pending" },
    },
  ],
};

function fixture() {
  const support = { ownerUnlocked: true, coordinatorSupported: true, hostSupported: true };
  const transport = {
    readAccount: vi
      .fn<ManagedGatewayTransport["readAccount"]>()
      .mockResolvedValue({ outcome: "ok", connection }),
    testConnection: vi
      .fn<ManagedGatewayTransport["testConnection"]>()
      .mockResolvedValue({ outcome: "ok", models: ["visible-model"] }),
    patchAccount: vi
      .fn<ManagedGatewayTransport["patchAccount"]>()
      .mockImplementation(async (input) => ({
        outcome: "saved",
        connection: {
          ...connection,
          definition: { ...connection.definition, definitionId: input.definitionId, revision: 6 },
        },
      })),
    setKey: vi.fn<ManagedGatewayTransport["setKey"]>().mockResolvedValue({ outcome: "saved" }),
    removeAccount: vi
      .fn<ManagedGatewayTransport["removeAccount"]>()
      .mockResolvedValue({ outcome: "removed" }),
  };
  return { support, transport, adapter: createManagedGatewayAdapter(() => support, transport) };
}

test("checks the response capability and reads Host and an older Dev independently", async () => {
  const { adapter, transport } = fixture();
  expect(supportsManagedGatewaySettings(new Headers())).toBe(false);
  // The paused header counts only beside the gateway capability.
  expect(gatewayDefinitionsPaused(new Headers({ [GATEWAY_DEFINITIONS_PAUSED_HEADER]: "1" }))).toBe(
    false,
  );
  expect(
    gatewayDefinitionsPaused(
      new Headers({ "X-Vorteo-Gateway-Accounts": "1", [GATEWAY_DEFINITIONS_PAUSED_HEADER]: "1" }),
    ),
  ).toBe(true);
  expect(gatewayDefinitionsPaused(new Headers({ "X-Vorteo-Gateway-Accounts": "1" }))).toBe(false);
  expect(supportsManagedGatewaySettings(new Headers({ "X-Vorteo-Gateway-Accounts": "1" }))).toBe(
    true,
  );
  expect(adapter.availability()).toBe("ready");
  expect(await adapter.readAccount(definitionId)).toEqual({
    outcome: "ok",
    account: {
      ...connection.definition,
      models: ["visible-model", "hidden-model"],
      environments: [
        { kind: "host", state: "ready", modelCount: 1 },
        { kind: "dev", state: "update_required" },
      ],
    },
  });
  expect(transport.readAccount).toHaveBeenCalledExactlyOnceWith({
    definitionId,
    headers: { "X-Vorteo-Gateway-Accounts": "1" },
  });
});

test.each([
  ["ownerUnlocked", "owner_required"],
  ["coordinatorSupported", "update_required"],
  ["hostSupported", "update_required"],
] as const)("guards every owner operation when %s becomes false", async (gate, outcome) => {
  const { adapter, support, transport } = fixture();
  expect(adapter.availability()).toBe("ready");
  support[gate] = false;
  expect(await adapter.readAccount(definitionId)).toEqual({ outcome });
  expect(await adapter.ports.test({ address, key, plainHttp: false })).toEqual({ outcome });
  expect(await adapter.ports.save(add)).toEqual({ outcome });
  expect(transport.readAccount).not.toHaveBeenCalled();
  expect(transport.testConnection).not.toHaveBeenCalled();
  expect(transport.patchAccount).not.toHaveBeenCalled();
  expect(transport.setKey).not.toHaveBeenCalled();
});

test("sends the freshly typed key through the write-free Test port", async () => {
  const { adapter, transport } = fixture();
  const draft = { address, key, plainHttp: false };
  expect(await adapter.ports.test(draft)).toEqual({ outcome: "ok", models: ["visible-model"] });
  expect(transport.testConnection).toHaveBeenCalledExactlyOnceWith(draft);
  expect(transport.readAccount).not.toHaveBeenCalled();
  expect(transport.patchAccount).not.toHaveBeenCalled();
  expect(transport.setKey).not.toHaveBeenCalled();
});

test("retries provisioning with the stable definition identity and retries a key write at its existing settings revision", async () => {
  const { adapter, transport } = fixture();
  transport.patchAccount.mockResolvedValueOnce({ outcome: "unconfirmed" });
  transport.setKey.mockResolvedValueOnce({ outcome: "unconfirmed" });
  expect(await adapter.ports.save(add)).toEqual({ outcome: "unconfirmed" });
  expect(transport.setKey).not.toHaveBeenCalled();
  expect(await adapter.ports.save(add)).toEqual({ outcome: "unconfirmed" });
  expect(await adapter.ports.save(add)).toMatchObject({ outcome: "saved" });
  const expectedPatch = {
    definitionId: "managed/fixture-creation",
    draft: { ...metadata, mode: "add", creationId: "fixture-creation" },
    headers: { "X-Vorteo-Gateway-Accounts": "1" },
  };
  const expectedKey = {
    kind: "gateway",
    definitionId: "managed/fixture-creation",
    expectedRevision: 6,
    value: key,
  };
  expect(transport.patchAccount.mock.calls).toEqual([[expectedPatch], [expectedPatch]]);
  expect(transport.setKey.mock.calls).toEqual([[expectedKey], [expectedKey]]);
});

test("refuses a key write when the save receipt points at another address", async () => {
  const { adapter, transport } = fixture();
  transport.patchAccount.mockResolvedValueOnce({
    outcome: "saved",
    connection: {
      ...connection,
      definition: { ...connection.definition, address: "https://other.example.test" },
    },
  });
  expect(await adapter.ports.save({ ...update, key })).toEqual({ outcome: "conflict" });
  expect(transport.setKey).not.toHaveBeenCalled();
});

test("keeps delivery pending when the key was saved and a fresh status read fails", async () => {
  const { adapter, transport } = fixture();
  transport.readAccount.mockRejectedValueOnce(new Error("fixture status failure"));
  expect(await adapter.ports.save({ ...update, key })).toMatchObject({
    outcome: "saved",
    account: {
      models: [],
      environments: [
        { kind: "host", state: "pending" },
        { kind: "dev", state: "update_required" },
      ],
    },
  });
  expect(transport.setKey).toHaveBeenCalledTimes(1);
});

test("saves a same-address metadata edit without a key write and keeps Host-only status", async () => {
  const { adapter, transport } = fixture();
  transport.patchAccount.mockResolvedValueOnce({
    outcome: "saved",
    connection: {
      definition: { ...connection.definition, revision: 6 },
      environments: [
        {
          kind: "host",
          supported: true,
          excluded: false,
          key: "delivered",
          catalog: { outcome: "ok", models: ["hidden-model"] },
        },
      ],
    },
  });
  expect(await adapter.ports.save(update)).toMatchObject({
    outcome: "saved",
    account: { environments: [{ kind: "host", state: "empty_catalog" }] },
  });
  expect(transport.patchAccount).toHaveBeenCalledExactlyOnceWith({
    definitionId,
    draft: update,
    headers: { "X-Vorteo-Gateway-Accounts": "1" },
  });
  expect(transport.setKey).not.toHaveBeenCalled();
});

test("with the Host offline, saved gateways stay listed and removable; adding and updating wait", async () => {
  // A capable coordinator and a disconnected Host: removal still goes through the coordinator.
  const { support, transport, adapter } = fixture();
  support.hostSupported = false;
  await expect(adapter.remove({ definitionId: "managed/gateway", revision: 6 })).resolves.toEqual({
    outcome: "removed",
  });
  expect(transport.removeAccount).toHaveBeenCalledOnce();
  expect(adapter.availability()).toBe("update_required");

  const coordinatorOnly = {
    ownerUnlocked: true,
    coordinatorSupported: true,
    hostSupported: false,
    paused: false,
  };
  expect(gatewaySectionActions(coordinatorOnly)).toEqual({
    visible: true,
    canAdd: false,
    canUpdate: false,
    canRemove: true,
    hostOffline: true,
  });
  expect(gatewaySectionActions({ ...coordinatorOnly, hostSupported: true })).toEqual({
    visible: true,
    canAdd: true,
    canUpdate: true,
    canRemove: true,
    hostOffline: false,
  });
  // Paused gateways: nothing can be added, and what is listed can still be removed.
  expect(
    gatewaySectionActions({ ...coordinatorOnly, hostSupported: true, paused: true }),
  ).toMatchObject({ visible: true, canAdd: false, canRemove: true });
  // Without the owner or a gateway-aware coordinator there is no section at all.
  expect(gatewaySectionActions({ ...coordinatorOnly, ownerUnlocked: false }).visible).toBe(false);
  expect(gatewaySectionActions({ ...coordinatorOnly, coordinatorSupported: false }).visible).toBe(
    false,
  );
});

test("an add whose key step meets a revision the coordinator moved retries the key once at the new revision", async () => {
  const { adapter, transport } = fixture();
  const creationId = "4a7d3b1e-2f6c-4e8a-9b5d-0c1e2f3a4b5c";
  const added = `managed/${creationId}`;
  // The coordinator bound another environment between the definition and the key: revision 7.
  transport.setKey.mockResolvedValueOnce({ outcome: "conflict" });
  transport.readAccount.mockResolvedValueOnce({
    outcome: "ok",
    connection: {
      ...connection,
      definition: { ...connection.definition, definitionId: added, revision: 7 },
    },
  });
  await expect(
    adapter.ports.save({ ...metadata, mode: "add", creationId, key: "synthetic-key" }),
  ).resolves.toMatchObject({ outcome: "saved" });
  expect(transport.setKey.mock.calls.map(([call]) => call.expectedRevision)).toEqual([6, 7]);
});
