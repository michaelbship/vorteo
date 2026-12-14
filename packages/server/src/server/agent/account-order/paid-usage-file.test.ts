import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { DaemonConfigStore } from "../../daemon-config-store.js";
import { PersistedConfigSchema } from "../../persisted-config.js";
import {
  PAID_USAGE_FILE,
  readPaidUsageFile,
  readStartupPaidUsage,
  startupPaidUsage,
} from "./paid-usage-file.js";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function initial(): MutableDaemonConfig {
  return {
    relay: { enabled: false },
    mcp: { injectIntoAgents: false },
    browserTools: { enabled: false },
    providers: {},
    metadataGeneration: { providers: [] },
    autoArchiveAfterMerge: false,
    enableTerminalAgentHooks: false,
    appendSystemPrompt: "",
  };
}

function tempHome(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "paid-usage-"));
  homes.push(dir);
  return dir;
}

const CHOSEN = { mode: "per-account", accounts: { "claude-home": "use" } } as const;

test("a daemon always reports the setting, the default until the coordinator projects it", () => {
  const store = new DaemonConfigStore(tempHome(), initial());
  expect(store.get().paidUsage).toEqual({ mode: "per-account", accounts: {} });
});

test("the projected setting lives in its own file and never in config.json", async () => {
  const paseoHome = tempHome();
  const store = new DaemonConfigStore(paseoHome, initial(), undefined, {
    reloadSource: { resolve: () => ({ mutable: initial(), overrideControlledPaths: [] }) },
  });
  await store.patch({ paidUsage: CHOSEN });
  expect(store.get().paidUsage).toEqual(CHOSEN);
  expect(await readPaidUsageFile(paseoHome)).toEqual(CHOSEN);
  const configFile = path.join(paseoHome, "config.json");
  expect(existsSync(configFile)).toBe(true);
  expect(readFileSync(configFile, "utf8")).not.toContain("paidUsage");

  // A later unrelated patch and a reload keep it, still outside config.json.
  await store.patch({ autoArchiveAfterMerge: true });
  await store.reload();
  expect(store.get().paidUsage).toEqual(CHOSEN);
  expect(readFileSync(configFile, "utf8")).not.toContain("paidUsage");

  // A restarted daemon reads it back at startup (bootstrap.ts).
  const restarted = new DaemonConfigStore(paseoHome, {
    ...initial(),
    paidUsage: await readPaidUsageFile(paseoHome),
  });
  expect(restarted.get().paidUsage).toEqual(CHOSEN);
});

test("a missing file is the default", async () => {
  expect(await readPaidUsageFile(tempHome())).toEqual({ mode: "per-account", accounts: {} });
});

for (const [kind, text] of [
  ["truncated", '{"mode":"keep-go'],
  ["written by a later version", '{"version":2,"mode":"ask-first","accounts":{}}'],
] as const)
  test(`S1: a ${kind} file reads as Wait, with a warning naming it`, async () => {
    const paseoHome = tempHome();
    const file = path.join(paseoHome, PAID_USAGE_FILE);
    writeFileSync(file, text);
    const warnings: string[] = [];
    expect(await readPaidUsageFile(paseoHome, (message) => warnings.push(message))).toEqual({
      mode: "wait",
      accounts: {},
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(file);
    expect(readFileSync(file, "utf8")).toBe(text);
  });

test("an older daemon's strict config parser still loads what this daemon wrote", async () => {
  const paseoHome = tempHome();
  const store = new DaemonConfigStore(paseoHome, initial());
  await store.patch({ paidUsage: CHOSEN });
  await store.patch({ autoArchiveAfterMerge: true });
  const written = JSON.parse(readFileSync(path.join(paseoHome, "config.json"), "utf8"));
  expect(PersistedConfigSchema.safeParse(written).success).toBe(true);
  // Control: the same file with the key inline is refused, as an older daemon refuses it.
  const inline = { ...written, daemon: { ...written.daemon, paidUsage: CHOSEN } };
  expect(PersistedConfigSchema.safeParse(inline).success).toBe(false);
});

test("a failed applyReplacement rolls back both paid-usage.json and config.json", async () => {
  const paseoHome = tempHome();
  const store = new DaemonConfigStore(paseoHome, initial());
  await store.patch({ paidUsage: CHOSEN, autoArchiveAfterMerge: false });
  const beforeConfig = readFileSync(path.join(paseoHome, "config.json"), "utf8");
  store.onFieldChange("autoArchiveAfterMerge", () => {
    throw new Error("subscriber failure");
  });
  expect(() =>
    store.patch({ paidUsage: { mode: "keep-going", accounts: {} }, autoArchiveAfterMerge: true }),
  ).toThrow();
  expect(await readPaidUsageFile(paseoHome)).toEqual(CHOSEN);
  expect(readFileSync(path.join(paseoHome, "config.json"), "utf8")).toBe(beforeConfig);
});

test("a daemon under a coordinator starts on Wait until the coordinator projects paidUsage", async () => {
  const paseoHome = tempHome();
  const managed = {
    sharedProviderPreferences: {
      version: 1 as const,
      revision: 1,
      providers: {},
      legacyProfiles: {},
      installation: {
        installationId: "4c07b582-7d41-4be4-9725-36f975708983",
        serverId: "srv-1",
        environment: "host" as const,
        revision: 1,
      },
    },
  };
  expect(startupPaidUsage(CHOSEN, true)).toEqual({ mode: "wait", accounts: {} });
  expect(startupPaidUsage(CHOSEN, false)).toEqual(CHOSEN);
  expect(await readStartupPaidUsage(paseoHome, managed)).toEqual({ mode: "wait", accounts: {} });
  expect(await readStartupPaidUsage(paseoHome, {})).toEqual({ mode: "per-account", accounts: {} });

  // Even without initial.paidUsage, a coordinator-managed DaemonConfigStore fails closed to Wait
  // so an older coordinator that omits paidUsage never enables automatic credit spending.
  const store = new DaemonConfigStore(paseoHome, { ...initial(), ...managed });
  expect(store.get().paidUsage).toEqual({ mode: "wait", accounts: {} });
});
