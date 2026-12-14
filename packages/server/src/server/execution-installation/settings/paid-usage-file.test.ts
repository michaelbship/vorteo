import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { InstallationSettingsSchema } from "@getpaseo/protocol/installation-settings";
import { writePrivateFileAtomicSync } from "../../private-files.js";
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

describe("S1: an unreadable sidecar latches Wait and is never silently replaced", () => {
  const WAIT = { mode: "wait", accounts: {} } as const;

  async function savedWait() {
    const directory = mkdtempSync(path.join(os.tmpdir(), "installation-settings-paid-"));
    directories.push(directory);
    const host = new SettingsEnvironmentFake("host");
    host.config.paidUsage = { mode: "per-account", accounts: {} };
    const service = new InstallationSettingsService(createSettingsJournal(directory), [host]);
    await service.reconcile();
    await service.update({
      expectedRevision: service.snapshot().revision,
      settings: { paidUsage: WAIT },
    });
    return { directory, host };
  }

  for (const [kind, damage] of [
    ["truncated", (text: string) => text.slice(0, Math.floor(text.length / 2))],
    ["written by a later version", (text: string) => text.replace('"version": 1', '"version": 2')],
  ] as const) {
    test(`a ${kind} file: Wait reaches the daemon, the file stays byte-identical, one warning`, async () => {
      const { directory, host } = await savedWait();
      const file = path.join(directory, PAID_USAGE_SETTINGS_FILE);
      const damaged = damage(readFileSync(file, "utf8"));
      expect(damaged).not.toBe(readFileSync(file, "utf8"));
      writeFileSync(file, damaged);
      // The daemon had been told something else since (as after an upgrade with the default).
      host.config.paidUsage = { mode: "per-account", accounts: {} };
      const warnings: string[] = [];
      const service = new InstallationSettingsService(
        createSettingsJournal(directory, { warn: (message) => warnings.push(message) }),
        [host],
      );
      expect(service.snapshot().settings?.paidUsage).toEqual(WAIT);
      await service.reconcile();
      expect(host.config.paidUsage).toEqual(WAIT);

      // An unrelated save keeps the damaged file exactly as it was.
      await service.update({
        expectedRevision: service.snapshot().revision,
        settings: { appendSystemPrompt: "Unrelated save" },
      });
      expect(readFileSync(file, "utf8")).toBe(damaged);
      expect(service.snapshot().settings?.paidUsage).toEqual(WAIT);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(file);

      // The owner's own new choice replaces it; the damaged file is kept beside it.
      const chosen = { mode: "per-account", accounts: {} } as const;
      await service.update({
        expectedRevision: service.snapshot().revision,
        settings: { paidUsage: chosen },
      });
      expect(JSON.parse(readFileSync(file, "utf8")).settings).toEqual(chosen);
      const kept = readdirSync(directory).filter((name) =>
        name.startsWith(`${PAID_USAGE_SETTINGS_FILE}.unreadable-`),
      );
      expect(kept).toHaveLength(1);
      expect(readFileSync(path.join(directory, kept[0]!), "utf8")).toBe(damaged);
    });
  }

  test("a non-ENOENT read error (directory at paid-usage.json) latches Wait without throwing", async () => {
    const { directory, host } = await savedWait();
    const file = path.join(directory, PAID_USAGE_SETTINGS_FILE);
    rmSync(file, { force: true });
    mkdirSync(file);
    host.config.paidUsage = { mode: "per-account", accounts: {} };
    const warnings: string[] = [];
    const service = new InstallationSettingsService(
      createSettingsJournal(directory, { warn: (message) => warnings.push(message) }),
      [host],
    );
    expect(service.snapshot().settings?.paidUsage).toEqual(WAIT);
    await service.reconcile();
    expect(host.config.paidUsage).toEqual(WAIT);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(file);
  });

  test("an unreadable file stays latched Wait and byte-identical across settings: null writes", async () => {
    const { directory } = await savedWait();
    const file = path.join(directory, PAID_USAGE_SETTINGS_FILE);
    const damaged = '{"version":2,"settings":null';
    writeFileSync(file, damaged);
    const warnings: string[] = [];
    const journal = createSettingsJournal(directory, {
      warn: (message) => warnings.push(message),
    });
    const current = journal.read()!;
    expect(current.settings?.paidUsage).toEqual(WAIT);

    // Unrelated write with settings: null (e.g., initial pre-settlement / conflict state) must not
    // clear the latch or overwrite the damaged sidecar.
    journal.write({ ...current, revision: 0, settings: null });
    expect(readFileSync(file, "utf8")).toBe(damaged);

    // Later save restoring settings without paidUsage must still read as latched Wait.
    const { paidUsage: _omitted, ...withoutPaid } = current.settings!;
    journal.write({ ...current, revision: current.revision + 2, settings: withoutPaid });
    expect(readFileSync(file, "utf8")).toBe(damaged);
    expect(journal.read()?.settings?.paidUsage).toEqual(WAIT);
    expect(warnings).toHaveLength(1);
  });

  test("an injected paid-usage.json write failure keeps the damaged file and latched Wait", async () => {
    const { directory } = await savedWait();
    const file = path.join(directory, PAID_USAGE_SETTINGS_FILE);
    const damaged = '{"version":2,"settings":null';
    writeFileSync(file, damaged);
    const warnings: string[] = [];
    const journal = createSettingsJournal(directory, {
      warn: (message) => warnings.push(message),
      writeFile(target, text) {
        if (target === file) throw new Error("disk full on paid-usage");
        writePrivateFileAtomicSync(target, text);
      },
    });
    const current = journal.read()!;
    expect(current.settings?.paidUsage).toEqual(WAIT);
    expect(() =>
      journal.write({
        ...current,
        revision: current.revision + 1,
        settings: { ...current.settings!, paidUsage: KEEP_GOING },
      }),
    ).toThrow("disk full on paid-usage");
    expect(readFileSync(file, "utf8")).toBe(damaged);
    expect(
      createSettingsJournal(directory, { warn: () => {} }).read()?.settings?.paidUsage,
    ).toEqual(WAIT);
  });

  test("an injected state.json commit failure rolls back to Wait on reopen instead of activating keep-going", async () => {
    const { directory } = await savedWait();
    const statePath = path.join(directory, "state.json");
    const journal = createSettingsJournal(directory, {
      warn: () => {},
      writeFile(target, text) {
        if (target === statePath) throw new Error("state.json write failed");
        writePrivateFileAtomicSync(target, text);
      },
    });
    const current = journal.read()!;
    expect(current.settings?.paidUsage).toEqual(WAIT);
    expect(() =>
      journal.write({
        ...current,
        revision: current.revision + 1,
        settings: { ...current.settings!, paidUsage: KEEP_GOING },
      }),
    ).toThrow("state.json write failed");
    // Reopening from disk sees the old state.json digest and falls back to previous (Wait).
    expect(
      createSettingsJournal(directory, { warn: () => {} }).read()?.settings?.paidUsage,
    ).toEqual(WAIT);
  });
});
