import { expect, test, vi } from "vitest";
import { openGatewayForm, type GatewayAccount, type GatewayFormPorts } from "./gateway-form";

const address = "https://gateway.example.test/model";
const key = "fixture-gateway-key";
const account: GatewayAccount = {
  definitionId: "fixture-gateway",
  revision: 4,
  name: "Example gateway",
  address,
  plainHttp: false,
  models: ["model-a", "model-b"],
  hiddenModels: ["model-b"],
  environments: [
    { kind: "host", state: "ready", modelCount: 1 },
    { kind: "dev", state: "update_required" },
  ],
};

function mockPorts() {
  return {
    test: vi.fn<GatewayFormPorts["test"]>().mockResolvedValue({
      outcome: "ok",
      models: ["model-a", "model-b"],
    }),
    save: vi.fn<GatewayFormPorts["save"]>().mockResolvedValue({ outcome: "saved", account }),
  };
}

function openAdd(ports: GatewayFormPorts) {
  const form = openGatewayForm({ mode: "add", creationId: "fixture-create" }, ports);
  form.setName("  Example gateway  ");
  form.setAddress("https://GATEWAY.example.test:443/model/v1/");
  form.setKey(key);
  return form;
}

test("tests the typed key without writing and saves only the selected advertised models", async () => {
  const ports = mockPorts();
  const form = openAdd(ports);
  expect(form.getState()).not.toHaveProperty("key");
  expect(form.getState().canSave).toBe(false);
  expect(await form.save()).toBeNull();
  await form.test();
  expect(ports.test).toHaveBeenCalledExactlyOnceWith({ address, key, plainHttp: false });
  expect(ports.save).not.toHaveBeenCalled();
  form.toggleModel("model-b");
  form.toggleModel("unadvertised");
  expect(await form.save()).toEqual(account);
  expect(ports.save).toHaveBeenCalledExactlyOnceWith({
    mode: "add",
    creationId: "fixture-create",
    name: account.name,
    address,
    key,
    plainHttp: false,
    hiddenModels: ["model-b"],
  });
  expect(await form.save()).toBeNull();
});

test("keeps the saved key on a same-address edit and reports Host and Dev independently", async () => {
  const ports = mockPorts();
  const form = openGatewayForm({ mode: "update", account }, ports);
  form.setName("New name");
  expect(form.setAddress(`${address}/v1/`)).toBe(false);
  expect(form.getState().environments).toEqual(account.environments);
  await form.test();
  expect(form.getState().issue).toBe("key_required");
  expect(ports.test).not.toHaveBeenCalled();
  expect(await form.save()).toEqual(account);
  expect(ports.save).toHaveBeenCalledExactlyOnceWith({
    mode: "update",
    definitionId: account.definitionId,
    expectedRevision: account.revision,
    name: "New name",
    address,
    plainHttp: false,
    hiddenModels: ["model-b"],
  });
});

test("keeps a saved gateway's address and HTTP permission fixed while a new key is tested", async () => {
  const ports = mockPorts();
  const form = openGatewayForm({ mode: "update", account }, ports);
  form.setKey(key);
  await form.test();
  expect(form.setAddress("https://other.example.test/model")).toBe(false);
  form.setPlainHttp(true);
  expect(form.getState()).toMatchObject({ address, plainHttp: false, tested: true, canSave: true });
  expect(ports.test).toHaveBeenCalledExactlyOnceWith({ address, key, plainHttp: false });
  expect(await form.save()).toEqual(account);
  expect(ports.save).toHaveBeenCalledExactlyOnceWith({
    mode: "update",
    definitionId: account.definitionId,
    expectedRevision: account.revision,
    name: account.name,
    address,
    key,
    plainHttp: false,
    hiddenModels: ["model-b"],
  });
});

test("treats a saved gateway's address as unchanged even when it was stored in another spelling", () => {
  const form = openGatewayForm(
    {
      mode: "update",
      account: { ...account, address: "https://GATEWAY.example.test:443/model/v1/" },
    },
    mockPorts(),
  );
  expect(form.getState()).toMatchObject({ keyRequired: false, canSave: true });
  expect(form.getState().models.map((model) => model.id)).toEqual(account.models);
});

test("requires permission for HTTP on private hosts and rejects address credentials and fragments", async () => {
  const ports = mockPorts();
  const form = openAdd(ports);
  for (const invalid of ["https://user@gateway.example.test", `${address}?q=a`, `${address}#x`]) {
    form.setAddress(invalid);
    form.setKey(key);
    await form.test();
    expect(form.getState().issue).toBe("invalid_address");
  }
  form.setAddress("http://192.168.1.20:4000/v1/");
  form.setKey(key);
  await form.test();
  expect(form.getState().issue).toBe("plain_http_consent_required");
  expect(ports.test).not.toHaveBeenCalled();
  form.setPlainHttp(true);
  await form.test();
  expect(ports.test).toHaveBeenCalledExactlyOnceWith({
    address: "http://192.168.1.20:4000",
    key,
    plainHttp: true,
  });
});

test.each([
  "key_rejected",
  "unreachable",
  "bad_answer",
  "owner_required",
  "update_required",
] as const)("keeps Save unavailable when Test reports %s", async (outcome) => {
  const ports = mockPorts();
  ports.test.mockResolvedValueOnce({ outcome });
  const form = openAdd(ports);
  await form.test();
  expect(form.getState()).toMatchObject({ issue: outcome, canSave: false, busy: null });
  expect(ports.save).not.toHaveBeenCalled();
});

test("reports an empty catalog separately and asks for a replacement on a rejected connection", async () => {
  const ports = mockPorts();
  const form = openGatewayForm(
    {
      mode: "update",
      account: { ...account, environments: [{ kind: "host", state: "key_rejected" }] },
    },
    ports,
  );
  expect(form.getState()).toMatchObject({ keyRequired: true, canSave: false });
  ports.test.mockResolvedValueOnce({ outcome: "ok", models: [] });
  form.setKey(key);
  await form.test();
  expect(form.getState()).toMatchObject({ issue: "empty_catalog", canSave: false });
});

test("uses the same creation ID on retry and ignores a duplicate Save while pending", async () => {
  const ports = mockPorts();
  let resolveFirst!: (value: Awaited<ReturnType<GatewayFormPorts["save"]>>) => void;
  ports.save.mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)));
  const form = openAdd(ports);
  await form.test();
  const firstSave = form.save();
  expect(await form.save()).toBeNull();
  resolveFirst({ outcome: "unconfirmed" });
  expect(await firstSave).toBeNull();
  expect(form.getState().issue).toBe("unconfirmed");
  expect(await form.save()).toEqual(account);
  expect(ports.save.mock.calls[0]).toEqual(ports.save.mock.calls[1]);
});

test("closing during Test discards its result and a later form starts without a key", async () => {
  const ports = mockPorts();
  let complete!: (value: Awaited<ReturnType<GatewayFormPorts["test"]>>) => void;
  ports.test.mockImplementationOnce(() => new Promise((resolve) => (complete = resolve)));
  const form = openAdd(ports);
  const testing = form.test();
  form.close();
  complete({ outcome: "ok", models: ["model-a"] });
  await testing;
  expect(form.getState().models).toHaveLength(0);
  expect(await form.save()).toBeNull();

  const later = openGatewayForm({ mode: "update", account }, ports);
  await later.test();
  expect(later.getState().issue).toBe("key_required");
  expect(ports.test).toHaveBeenCalledTimes(1);
  expect(ports.save).not.toHaveBeenCalled();
});
