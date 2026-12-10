import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { InstallationConfig } from "../config.js";
import { createInstallationSettings } from "./runtime.js";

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

function olderDev() {
  const client = {
    getLastServerInfoMessage: () => ({
      features: { installationSettingsAuthority: true, claudeAccountCreation: true },
    }),
    createGatewayAccount: vi.fn(async () => undefined),
    createClaudeAccount: vi.fn(async () => undefined),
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

test("an older Dev skips its gateway binding and still creates its other accounts", async () => {
  const { client, environment } = olderDev();
  await expect(environment.prepareProviderAccounts([gateway, claude])).resolves.toBeUndefined();
  expect(client.createGatewayAccount).not.toHaveBeenCalled();
  expect(client.createClaudeAccount).toHaveBeenCalledExactlyOnceWith(
    claude.accountSetup!.creationId,
    "Work",
    undefined,
  );
});
