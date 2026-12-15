import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { DaemonConfigStore } from "../../daemon-config-store.js";
import { PersistedConfigSchema } from "../../persisted-config.js";
import {
  ACCOUNT_ORDER_MOVES_FILE,
  readAccountOrderMovesFile,
  startupAccountOrderMoves,
} from "./moves-file.js";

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
  const dir = mkdtempSync(path.join(tmpdir(), "account-order-moves-"));
  homes.push(dir);
  return dir;
}

test("a daemon always reports the setting, off until the coordinator projects it", () => {
  const store = new DaemonConfigStore(tempHome(), initial());
  expect(store.get().accountOrderMoves).toEqual({ enabled: false, afterLast: "wait" });
});

test("the projected setting lives in its own file and never in config.json", async () => {
  const paseoHome = tempHome();
  // A reload rebuilds the config from config.json, which never has the setting.
  const store = new DaemonConfigStore(paseoHome, initial(), undefined, {
    reloadSource: { resolve: () => ({ mutable: initial(), overrideControlledPaths: [] }) },
  });
  await store.patch({ accountOrderMoves: { enabled: true, afterLast: "ask" } });

  expect(store.get().accountOrderMoves).toEqual({ enabled: true, afterLast: "ask" });
  expect(await readAccountOrderMovesFile(paseoHome)).toEqual({ enabled: true, afterLast: "ask" });
  const configFile = path.join(paseoHome, "config.json");
  expect(existsSync(configFile)).toBe(true);
  expect(readFileSync(configFile, "utf8")).not.toContain("accountOrderMoves");

  // A later unrelated patch and a reload keep it, still outside config.json.
  await store.patch({ autoArchiveAfterMerge: true });
  await store.reload();
  expect(store.get().accountOrderMoves).toEqual({ enabled: true, afterLast: "ask" });
  expect(readFileSync(configFile, "utf8")).not.toContain("accountOrderMoves");

  // A restarted daemon reads it back at startup.
  const restarted = new DaemonConfigStore(paseoHome, {
    ...initial(),
    accountOrderMoves: await readAccountOrderMovesFile(paseoHome),
  });
  expect(restarted.get().accountOrderMoves).toEqual({ enabled: true, afterLast: "ask" });
});

test("an unreadable file leaves moves off", async () => {
  const paseoHome = tempHome();
  const file = path.join(paseoHome, ACCOUNT_ORDER_MOVES_FILE);
  writeFileSync(file, '{"enabled":"yes"}');
  expect(await readAccountOrderMovesFile(paseoHome)).toEqual({
    enabled: false,
    afterLast: "wait",
  });
});

test("an older daemon's strict config parser still loads what this daemon wrote", async () => {
  const paseoHome = tempHome();
  const store = new DaemonConfigStore(paseoHome, initial());
  await store.patch({ accountOrderMoves: { enabled: true, afterLast: "ask" } });
  await store.patch({ autoArchiveAfterMerge: true });
  const written = JSON.parse(readFileSync(path.join(paseoHome, "config.json"), "utf8"));
  // The persisted schema has no accountOrderMoves key, so it parses exactly as an older one.
  expect(PersistedConfigSchema.safeParse(written).success).toBe(true);
  // Control: the same file with the key inline is refused, as an older daemon refuses it.
  const inline = {
    ...written,
    daemon: { ...written.daemon, accountOrderMoves: { enabled: true, afterLast: "ask" } },
  };
  expect(PersistedConfigSchema.safeParse(inline).success).toBe(false);
});

test("a daemon under a coordinator starts with moves off until the coordinator projects them", () => {
  // config.json and the setting's file are written one after the other; a stop between the two
  // must not let a new order run under an old switch, so the coordinator's next pass decides.
  const saved = { enabled: true, afterLast: "wait" as const };
  expect(startupAccountOrderMoves(saved, true)).toEqual({ enabled: false, afterLast: "wait" });
  expect(startupAccountOrderMoves(saved, false)).toEqual(saved);
});
