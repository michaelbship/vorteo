import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { InstallationSettingsSchema } from "@getpaseo/protocol/installation-settings";
import { PAID_USAGE_SETTINGS_FILE } from "./paid-usage-file.js";
import { SettingsEnvironmentFake } from "./fakes.js";
import { createSettingsJournal } from "./runtime.js";
import { InstallationSettingsService } from "./service.js";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const KEEP_GOING = { mode: "keep-going", accounts: {} } as const;

async function savedWithPaidUsage() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "installation-settings-paid-"));
  directories.push(directory);
  const host = new SettingsEnvironmentFake("host");
  const service = new InstallationSettingsService(createSettingsJournal(directory), [host]);
  await service.reconcile();
  await service.update({
    expectedRevision: service.snapshot().revision,
    settings: { paidUsage: KEEP_GOING, accountOrderMoves: { enabled: true, afterLast: "ask" } },
  });
  return { directory, host, service };
}

/** What a coordinator from before both sidecar settings validates. */
const OlderSettings = InstallationSettingsSchema.omit({ paidUsage: true, accountOrderMoves: true });

test("state.json and its backups never hold the setting, so an older coordinator still reads them", async () => {
  const { directory, service } = await savedWithPaidUsage();
  expect(service.snapshot().settings?.paidUsage).toEqual(KEEP_GOING);
  const state = readFileSync(path.join(directory, "state.json"), "utf8");
  expect(state).not.toContain("paidUsage");
  expect(() => OlderSettings.parse(JSON.parse(state).settings)).not.toThrow();
  expect(
    JSON.parse(readFileSync(path.join(directory, PAID_USAGE_SETTINGS_FILE), "utf8")),
  ).toMatchObject({ version: 1, settings: KEEP_GOING });
  for (const file of readdirSync(path.join(directory, "backups")))
    expect(readFileSync(path.join(directory, "backups", file), "utf8")).not.toContain("paidUsage");
  // Control: with the key inline, the older parser refuses the settings.
  expect(() =>
    OlderSettings.parse({ ...JSON.parse(state).settings, paidUsage: KEEP_GOING }),
  ).toThrow();
});

test("a restarted coordinator reads the setting back from its own file", async () => {
  const { directory, host, service } = await savedWithPaidUsage();
  const restarted = new InstallationSettingsService(createSettingsJournal(directory), [host]);
  expect(restarted.snapshot()).toEqual(service.snapshot());
});

test("an installation that never sets it gets no extra file", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "installation-settings-paid-"));
  directories.push(directory);
  const service = new InstallationSettingsService(createSettingsJournal(directory), [
    new SettingsEnvironmentFake("host"),
  ]);
  await service.reconcile();
  expect(existsSync(path.join(directory, PAID_USAGE_SETTINGS_FILE))).toBe(false);
});

test("rollback, an older coordinator's own edit, then re-upgrade: both edits survive", async () => {
  const { directory } = await savedWithPaidUsage();
  const statePath = path.join(directory, "state.json");
  // The older coordinator edits state.json and never touches the sidecar.
  const raw = JSON.parse(readFileSync(statePath, "utf8"));
  writeFileSync(
    statePath,
    JSON.stringify({
      ...raw,
      revision: raw.revision + 1,
      settings: { ...raw.settings, appendSystemPrompt: "Edited after rollback" },
    }),
    { mode: 0o600 },
  );
  const upgradedAgain = createSettingsJournal(directory).read();
  expect(upgradedAgain?.settings?.appendSystemPrompt).toBe("Edited after rollback");
  expect(upgradedAgain?.settings?.paidUsage).toEqual(KEEP_GOING);
});

test("an unreadable sidecar is ignored: the setting reads as never set", async () => {
  const { directory } = await savedWithPaidUsage();
  writeFileSync(
    path.join(directory, PAID_USAGE_SETTINGS_FILE),
    '{"version":1,"settings":{"mode":"spend"}}',
  );
  const read = createSettingsJournal(directory).read();
  expect(read?.settings?.paidUsage).toBeUndefined();
  expect(read?.settings?.accountOrderMoves).toEqual({ enabled: true, afterLast: "ask" });
});
