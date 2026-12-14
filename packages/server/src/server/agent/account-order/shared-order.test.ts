import { expect, test } from "vitest";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { stampAccountOrderPlaces } from "../../execution-installation/settings/account-order-places.js";
import { projectInstallationProviders } from "../../execution-installation/settings/providers.js";
import { readSharedAccountOrder } from "./shared-order.js";

const HOME_CREATION = "11111111-1111-4111-8111-111111111111";
const WORK_CREATION = "22222222-2222-4222-8222-222222222222";

function config(
  providers: MutableDaemonConfig["providers"],
  accountOrderMoves?: MutableDaemonConfig["accountOrderMoves"],
): MutableDaemonConfig {
  return {
    mcp: { injectIntoAgents: false },
    browserTools: { enabled: false },
    providers,
    metadataGeneration: { providers: [] },
    autoArchiveAfterMerge: false,
    enableTerminalAgentHooks: false,
    appendSystemPrompt: "",
    ...(accountOrderMoves ? { accountOrderMoves } : {}),
  };
}

function rows(value: ReturnType<typeof readSharedAccountOrder>) {
  if (value.kind !== "stored") throw new Error(`unexpected ${value.kind}`);
  return value.order.rows.map(({ account }) => account);
}

test("accounts follow the Settings order: family rank, then place within the family", () => {
  const reading = readSharedAccountOrder(
    config(
      {
        codex: { order: 1 },
        "claude-studio": { extends: "claude", order: 0.01 },
        claude: { order: 0 },
        "claude-spare": { extends: "claude", order: 0.02 },
      },
      { enabled: true, afterLast: "ask" },
    ),
  );
  expect(rows(reading)).toEqual(["claude", "claude-studio", "claude-spare", "codex"]);
  expect(reading.kind === "stored" && reading.order).toMatchObject({
    enabled: true,
    afterLast: "ask",
  });
});

test("reordering accounts in Settings changes the order and its revision", () => {
  const before = readSharedAccountOrder(
    config({ claude: { order: 0 }, "claude-studio": { extends: "claude", order: 0.01 } }),
  );
  const after = readSharedAccountOrder(
    config({ claude: { order: 0.01 }, "claude-studio": { extends: "claude", order: 0 } }),
  );
  expect(rows(before)).toEqual(["claude", "claude-studio"]);
  expect(rows(after)).toEqual(["claude-studio", "claude"]);
  expect(before.kind === "stored" && after.kind === "stored" && before.revision).not.toBe(
    after.kind === "stored" && after.revision,
  );
});

test("ties and unranked accounts keep the projected order; removed and disabled leave", () => {
  const reading = readSharedAccountOrder(
    config({
      "claude-b": { extends: "claude", order: 2 },
      "claude-a": { extends: "claude", order: 2 },
      "claude-gone": { extends: "claude", order: 0, removed: true },
      "claude-off": { extends: "claude", order: 0, enabled: false },
      "claude-new": { extends: "claude" },
    }),
  );
  expect(rows(reading)).toEqual(["claude-b", "claude-a", "claude-new"]);
});

test("without the shared setting nothing moves", () => {
  const reading = readSharedAccountOrder(config({ claude: { order: 0 } }));
  expect(reading.kind === "stored" && reading.order).toMatchObject({
    enabled: false,
    afterLast: "wait",
  });
});

test("with places stamped in Settings, a family follows the Settings order even when config.json differs", () => {
  // Settings lists Home then Work. Turning moves on stamps each account's place (family rank
  // plus place over 100) into its policy; this daemon's config.json lists Work first, as when
  // its local bindings were created in another order.
  const connected = (name: string, creationId: string, order: number): InstallationProvider => ({
    id: `managed/${name}`,
    providerType: "claude",
    accountSetup: { provider: "claude", creationId, signIn: "full" },
    bindings: { host: `claude-account-${name}` },
    policy: { label: name, order },
  });
  const definitions = [connected("home", HOME_CREATION, 0), connected("work", WORK_CREATION, 0.01)];
  const local: MutableDaemonConfig["providers"] = {
    "claude-account-work": { extends: "claude", label: "work" },
    "claude-account-home": { extends: "claude", label: "home" },
  };
  const projected = projectInstallationProviders(definitions, "host", local);
  expect(rows(readSharedAccountOrder(config(projected)))).toEqual([
    "claude-account-home",
    "claude-account-work",
  ]);
});

test("when stored places disagree with the list, hosts follow the stored places, as Settings shows", () => {
  const connected = (name: string, creationId: string, order: number): InstallationProvider => ({
    id: `managed/${name}`,
    providerType: "claude",
    accountSetup: { provider: "claude", creationId, signIn: "full" },
    bindings: { host: `claude-account-${name}` },
    policy: { label: name, order },
  });
  // Home is first in the list with the later place; Studio second with the earlier one.
  const definitions = [
    connected("home", HOME_CREATION, 0.02),
    connected("work", WORK_CREATION, 0.01),
  ];
  const local: MutableDaemonConfig["providers"] = {
    "claude-account-home": { extends: "claude", label: "home" },
    "claude-account-work": { extends: "claude", label: "work" },
  };
  const projected = projectInstallationProviders(
    stampAccountOrderPlaces(definitions) ?? definitions,
    "host",
    local,
  );
  expect(rows(readSharedAccountOrder(config(projected)))).toEqual([
    "claude-account-work",
    "claude-account-home",
  ]);
});
