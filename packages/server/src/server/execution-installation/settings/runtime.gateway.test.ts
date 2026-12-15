import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { InstallationConfig } from "../config.js";
import {
  createInstallationSettings,
  createSettingsJournal,
  gatewayDefinitionsStore,
} from "./runtime.js";
import { SettingsEnvironmentFake } from "./fakes.js";
import { InstallationSettingsService } from "./service.js";

// Fails the write that marks a gateway entry committed, the last step of a settings save.
const fault = vi.hoisted(() => ({ failCommitMark: false, failState: false }));
vi.mock("../../private-files.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../private-files.js")>();
  return {
    ...actual,
    writePrivateFileAtomicSync(file: string, data: string | NodeJS.ArrayBufferView) {
      if (fault.failState && file.endsWith("state.json"))
        throw new Error("No space left on device");
      if (fault.failCommitMark && file.endsWith("gateway-definitions.json")) {
        const { entries } = JSON.parse(String(data)) as { entries: { committed: boolean }[] };
        if (entries.length === 1 && entries[0]!.committed)
          throw new Error("No space left on device");
      }
      actual.writePrivateFileAtomicSync(file, data);
    },
  };
});

const creationId = "71fca551-79a4-4af9-b9e6-9ec7222f9e1d";
const gateway: InstallationProvider = {
  id: `managed/${creationId}`,
  providerType: "claude",
  accountSetup: { provider: "gateway", creationId, address: "https://gateway.example.test" },
  bindings: { "dev-id": `gateway-account-${creationId}` },
  policy: { label: "Model gateway" },
};
const claude: InstallationProvider = {
  id: "managed/claude-work",
  providerType: "claude",
  accountSetup: { provider: "claude", creationId: "c6c1b1f0-5b0f-4d7e-9b44-1f1e8d0c2a11" },
  bindings: { "dev-id": "claude-account-c6c1b1f0-5b0f-4d7e-9b44-1f1e8d0c2a11" },
  policy: { label: "Work" },
};
const generic: InstallationProvider = {
  id: "managed/generic-custom",
  providerType: "custom",
  accountSetup: {
    provider: "generic",
    baseProviderId: "custom",
    creationId: "d7d2c2f1-6c10-4e8f-8c55-2a2f9e1d3b22",
  },
  bindings: { "dev-id": "custom-account-d7d2c2f1-6c10-4e8f-8c55-2a2f9e1d3b22" },
  policy: { label: "Custom API" },
};

function containerEnvironment() {
  const client = {
    getLastServerInfoMessage: () => ({
      features: {
        installationSettingsAuthority: true,
        claudeAccountCreation: true,
        genericAccountCreation: true,
        installationGatewayAccounts: true,
        gatewayAccountCreation: true,
        gatewayKeyDelivery: true,
      },
    }),
    createGatewayAccount: vi.fn(async () => undefined),
    createProviderAccount: vi.fn(async () => undefined),
    createClaudeAccount: vi.fn(async () => undefined),
    patchDaemonConfig: vi.fn(async (patch: unknown) => ({ config: patch })),
    close: vi.fn(async () => undefined),
  };
  const stateDir = mkdtempSync(path.join(tmpdir(), "settings-runtime-"));
  const config = {
    stateDir,
    ownerPasswordFile: path.join(stateDir, "owner-password"),
    public: { environments: [{ serverId: "dev-id", kind: "container" }] },
  } as unknown as InstallationConfig;
  const service = createInstallationSettings(config, undefined, async () => {
    return client as unknown as DaemonClient;
  });
  const [environment] = service["environments"];
  return { client, environment };
}

test("a container environment never supports, creates, or receives model gateway or generic plugin accounts", async () => {
  const { client, environment } = containerEnvironment();
  await expect(environment.supportsGatewayAccounts?.()).resolves.toBe(false);
  await expect(
    environment.prepareProviderAccounts([gateway, generic, claude]),
  ).resolves.toBeUndefined();
  expect(client.createGatewayAccount).not.toHaveBeenCalled();
  expect(client.createProviderAccount).not.toHaveBeenCalled();
  expect(client.createClaudeAccount).toHaveBeenCalledExactlyOnceWith(
    claude.accountSetup!.creationId,
    "Work",
    undefined,
  );
  await environment.patch({
    installationProviderPolicy: {
      revision: 1,
      definitions: [gateway, generic, claude],
      exclusions: [],
    },
  });
  expect(client.patchDaemonConfig).toHaveBeenCalledWith(
    expect.objectContaining({
      installationProviderPolicy: expect.objectContaining({
        definitions: [claude],
      }),
    }),
  );
});

test("a failure at the gateway commit mark after state.json leaves reply, live state, next save and restart in agreement", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "installation-settings-"));
  const hostGateway: InstallationProvider = {
    ...gateway,
    bindings: { host: gateway.bindings["dev-id"]! },
  };
  try {
    const warnings: string[] = [];
    const service = new InstallationSettingsService(
      createSettingsJournal(directory, { warn: (message) => warnings.push(message) }),
      [new SettingsEnvironmentFake("host")],
    );
    await service.reconcile();
    const saved = await service.update({
      expectedRevision: service.snapshot().revision,
      settings: { providerDefinitions: [hostGateway] },
    });

    fault.failCommitMark = true;
    const reply = await service.update({
      expectedRevision: saved.revision,
      settings: { appendSystemPrompt: "Saved while the mark failed" },
    });
    fault.failCommitMark = false;
    expect(reply.revision).toBe(saved.revision + 1);
    expect(service.snapshot()).toEqual(reply);
    expect(warnings.some((warning) => warning.includes("could not be marked saved"))).toBe(true);
    // A restart reads exactly what the owner was told was saved, gateway included.
    expect(createSettingsJournal(directory).read()).toEqual(reply);

    // The next save builds on the live revision and marks the earlier entry on its way.
    const next = await service.update({
      expectedRevision: reply.revision,
      settings: { appendSystemPrompt: "The next save" },
    });
    expect(next.revision).toBe(reply.revision + 1);
    expect(createSettingsJournal(directory).read()).toEqual(next);
    expect(next.settings?.providerDefinitions).toEqual([hostGateway]);
  } finally {
    fault.failCommitMark = false;
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a save never builds a gateway entry on an earlier state.json that is not yet on disk", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "installation-settings-"));
  const hostGateway: InstallationProvider = {
    ...gateway,
    bindings: { host: gateway.bindings["dev-id"]! },
  };
  try {
    const service = new InstallationSettingsService(createSettingsJournal(directory), [
      new SettingsEnvironmentFake("host"),
    ]);
    await service.reconcile();
    await service.update({
      expectedRevision: service.snapshot().revision,
      settings: { providerDefinitions: [hostGateway] },
    });
    const definitions = path.join(directory, "gateway-definitions.json");
    const state = path.join(directory, "state.json");
    const store = gatewayDefinitionsStore(directory);
    const entry = (label: string) => ({
      revision: 9,
      settings: { order: [], gateways: [{ ...hostGateway, policy: { label } }], references: [] },
    });
    // An earlier save left its entry unmarked, and its state.json is the visible one.
    const visible = readFileSync(state, "utf8");
    const unmarked = '{"revision": 8}';
    store.prepare(entry("Earlier"), unmarked, visible);
    writeFileSync(state, unmarked, { mode: 0o600 });
    const before = readFileSync(definitions, "utf8");

    // That state.json cannot be flushed: the next save is refused before it writes anything.
    expect(() =>
      store.prepare(entry("Later"), '{"revision": 9}', unmarked, () => {
        throw new Error("The last settings save has not reached the disk yet. Try again.");
      }),
    ).toThrow("has not reached the disk yet");
    expect(readFileSync(definitions, "utf8")).toBe(before);

    // Once it flushes, the next save builds on it.
    let flushed = 0;
    expect(
      store.prepare(entry("Later"), '{"revision": 9}', unmarked, () => (flushed += 1)),
    ).not.toBeNull();
    expect(flushed).toBe(1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a file that breaks while running, then a save that never reaches state.json, pauses gateways at restart", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "installation-settings-"));
  const hostGateway: InstallationProvider = {
    ...gateway,
    bindings: { host: gateway.bindings["dev-id"]! },
  };
  try {
    const service = new InstallationSettingsService(createSettingsJournal(directory), [
      new SettingsEnvironmentFake("host"),
    ]);
    await service.reconcile();
    const saved = await service.update({
      expectedRevision: service.snapshot().revision,
      settings: { providerDefinitions: [hostGateway] },
    });
    // The definitions file turns unreadable while the coordinator runs, and the next save, which
    // moves it aside and starts a fresh one, fails to write state.json.
    chmodSync(path.join(directory, "gateway-definitions.json"), 0o000);
    fault.failState = true;
    await expect(
      service.update({ expectedRevision: saved.revision, settings: { appendSystemPrompt: "x" } }),
    ).rejects.toThrow();
    fault.failState = false;

    // At restart the gateways are paused, keys kept, rather than missing and withdrawn.
    const warnings: string[] = [];
    const journal = createSettingsJournal(directory, { warn: (message) => warnings.push(message) });
    const read = journal.read();
    expect(read?.revision).toBe(saved.revision);
    expect(journal.gatewaysUnavailable?.()).toBe(true);
    expect(warnings.join("\n")).toMatch(/paused/i);
  } finally {
    fault.failState = false;
    rmSync(directory, { recursive: true, force: true });
  }
});

test("read never promotes an uncommitted gateway entry when state.json cannot be flushed", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "installation-settings-"));
  const hostGateway: InstallationProvider = {
    ...gateway,
    bindings: { host: gateway.bindings["dev-id"]! },
  };
  try {
    const service = new InstallationSettingsService(createSettingsJournal(directory), [
      new SettingsEnvironmentFake("host"),
    ]);
    await service.reconcile();
    const saved = await service.update({
      expectedRevision: service.snapshot().revision,
      settings: { providerDefinitions: [hostGateway] },
    });
    const stateFile = path.join(directory, "state.json");
    const state1Text = readFileSync(stateFile, "utf8");

    // Save 2 writes state.json in cache, then fails both state.json flushes.
    const failingJournal = createSettingsJournal(directory, {
      sync(target) {
        if (target === stateFile) throw new Error("EIO flush failed");
      },
      warn: () => {},
    });
    expect(() =>
      failingJournal.write({
        ...saved,
        revision: saved.revision + 1,
        settings: { ...saved.settings!, appendSystemPrompt: "Unflushed save" },
      }),
    ).toThrow("EIO flush failed");

    // A read while state.json still cannot be flushed warns and keeps the prior committed entry
    // on disk rather than promoting the uncommitted entry.
    const warnings: string[] = [];
    const read = createSettingsJournal(directory, {
      sync(target) {
        if (target === stateFile) throw new Error("EIO flush failed");
      },
      warn: (message) => warnings.push(message),
    }).read();
    expect(read?.revision).toBe(saved.revision + 1);
    expect(warnings.some((message) => message.includes("could not be marked saved"))).toBe(true);

    // Simulate power loss discarding the unflushed state.json (reverting to state1): the earlier
    // committed gateway entry is still intact and loads cleanly.
    writeFileSync(stateFile, state1Text, { mode: 0o600 });
    const recovered = createSettingsJournal(directory).read();
    expect(recovered?.revision).toBe(saved.revision);
    expect(recovered?.settings?.providerDefinitions).toEqual([hostGateway]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
