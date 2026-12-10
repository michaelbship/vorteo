import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { ACCOUNT_ORDER_MOVES_SETTINGS_FILE } from "./account-order-moves-file.js";
import { SettingsEnvironmentFake } from "./fakes.js";
import { createSettingsJournal } from "./runtime.js";
import { InstallationSettingsService } from "./service.js";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

async function savedWithMoves() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "installation-settings-moves-"));
  directories.push(directory);
  const host = new SettingsEnvironmentFake("host");
  const service = new InstallationSettingsService(createSettingsJournal(directory), [host]);
  await service.reconcile();
  await service.update({
    expectedRevision: service.snapshot().revision,
    settings: { accountOrderMoves: { enabled: true, afterLast: "ask" } },
  });
  return { directory, host, service };
}

test("state.json never holds the setting, so an older coordinator can still read it", async () => {
  const { directory, service } = await savedWithMoves();
  expect(service.snapshot().settings?.accountOrderMoves).toEqual({
    enabled: true,
    afterLast: "ask",
  });
  const state = readFileSync(path.join(directory, "state.json"), "utf8");
  expect(state).not.toContain("accountOrderMoves");
  expect(
    JSON.parse(readFileSync(path.join(directory, ACCOUNT_ORDER_MOVES_SETTINGS_FILE), "utf8")),
  ).toMatchObject({ version: 1, settings: { enabled: true, afterLast: "ask" } });
  for (const file of readdirSync(path.join(directory, "backups")))
    expect(readFileSync(path.join(directory, "backups", file), "utf8")).not.toContain(
      "accountOrderMoves",
    );
});

test("a restarted coordinator reads the setting back from its own file", async () => {
  const { directory, host, service } = await savedWithMoves();
  const restarted = new InstallationSettingsService(createSettingsJournal(directory), [host]);
  expect(restarted.snapshot()).toEqual(service.snapshot());
});

test("an installation that never sets it gets no extra file", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "installation-settings-moves-"));
  directories.push(directory);
  const service = new InstallationSettingsService(createSettingsJournal(directory), [
    new SettingsEnvironmentFake("host"),
  ]);
  await service.reconcile();
  expect(existsSync(path.join(directory, ACCOUNT_ORDER_MOVES_SETTINGS_FILE))).toBe(false);
});
