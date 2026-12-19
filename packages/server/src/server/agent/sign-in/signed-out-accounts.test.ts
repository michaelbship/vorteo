import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderUsage } from "../../messages.js";
import {
  SignedOutAccounts,
  SignedOutAlerts,
  type SignedOutAccountsOptions,
  type SignedOutAlert,
} from "./signed-out-accounts.js";

const T0 = Date.parse("2026-12-19T08:00:00.000Z");
const MINUTE = 60_000;

function createLogger() {
  const logger = {
    debug: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    child: () => logger,
  };
  return logger as never;
}

function reading(overrides: Partial<ProviderUsage> = {}): ProviderUsage {
  return {
    providerId: "claude-3",
    displayName: "Claude 3",
    status: "available",
    planLabel: null,
    windows: [],
    ...overrides,
  };
}

const rejected = reading({ status: "error", authRecovery: { instructions: "Sign in again." } });

function harness() {
  const clock = { now: T0 };
  const signedOut: Array<string | null> = [];
  const signedIn: string[] = [];
  const options: SignedOutAccountsOptions = {
    file: null,
    logger: createLogger(),
    now: () => clock.now,
    onSignedOut: (_account, agentId) => signedOut.push(agentId),
    onSignedIn: (_provider, evidence) => signedIn.push(evidence),
  };
  return { accounts: new SignedOutAccounts(options), options, clock, signedOut, signedIn };
}

describe("SignedOutAccounts", () => {
  const directories: string[] = [];
  afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
  });

  // Ten threads failed 43 times on one dead sign-in: the owner gets one alert, not 43.
  it("announces a sign-out once however many turns fail on it", () => {
    const { accounts, signedOut } = harness();

    accounts.reportTurnFailure("claude-3", "thread-1", null);
    accounts.reportTurnFailure("claude-3", "thread-2", null);
    accounts.reportTurnFailure("claude-3", "thread-1", null);

    expect(accounts.isSignedOut("claude-3")).toBe(true);
    expect(signedOut).toEqual(["thread-1"]);
  });

  it("keeps the hold when a turn that began before it completes, and lifts it for a later one", () => {
    const { accounts, clock, signedOut, signedIn } = harness();
    accounts.reportTurnFailure("claude-3", "thread-1", null);

    accounts.reportTurnCompleted("claude-3", new Date(T0 - MINUTE));
    accounts.reportTurnCompleted("claude-3", null);
    expect(accounts.isSignedOut("claude-3")).toBe(true);

    clock.now = T0 + 5 * MINUTE;
    accounts.reportTurnCompleted("claude-3", new Date(clock.now));
    expect(accounts.isSignedOut("claude-3")).toBe(false);
    expect(signedIn).toEqual(["turn"]);

    // A turn still dying on the old sign-in says nothing about the new one.
    accounts.reportTurnFailure("claude-3", "thread-3", new Date(T0 + MINUTE));
    accounts.reportTurnFailure("claude-3", "thread-3", null);
    expect(accounts.isSignedOut("claude-3")).toBe(false);

    // A sign-out after a recovery is a new one and earns its own alert.
    clock.now = T0 + 9 * MINUTE;
    accounts.reportTurnFailure("claude-3", "thread-2", new Date(T0 + 6 * MINUTE));
    expect(signedOut).toEqual(["thread-1", "thread-2"]);
  });

  it("holds after two refused usage checks in a row and resumes on a working one", () => {
    const { accounts, signedOut, signedIn } = harness();

    accounts.observeUsage([rejected]);
    accounts.observeUsage([reading()]);
    accounts.observeUsage([rejected]);
    expect(accounts.isSignedOut("claude-3")).toBe(false);

    accounts.observeUsage([rejected]);
    expect(signedOut).toEqual([null]);
    expect(accounts.overlay(reading()).authRecovery).toBeDefined();
    // The hold mark rides on a reading that already asks for a sign-in too.
    expect(accounts.overlay(rejected).signedOutSince).toBe(new Date(T0).toISOString());

    // A reading rebuilt from old limit messages never reached the provider, so it proves nothing.
    accounts.observeUsage([
      reading({
        details: [{ id: "claude-limit-observation", label: "Source", value: "Last limit message" }],
      }),
    ]);
    // Nor does the last good reading a provider repeats while it backs off from a rate limit.
    accounts.observeUsage([
      reading({ details: [{ id: "claude-rate-limited", label: "Status", value: "Rate limited" }] }),
    ]);
    expect(accounts.isSignedOut("claude-3")).toBe(true);

    accounts.observeUsage([reading()]);
    expect(accounts.isSignedOut("claude-3")).toBe(false);
    expect(signedIn).toEqual(["usage"]);
    expect(accounts.overlay(reading()).authRecovery).toBeUndefined();
    expect(accounts.overlay(reading()).signedOutSince).toBeUndefined();
  });

  // The token can keep answering usage checks for a while after the CLI lost its sign-in.
  it("ignores a working usage check until one has seen the account without its sign-in", () => {
    const { accounts } = harness();
    accounts.reportTurnFailure("claude-3", "thread-1", null);

    accounts.observeUsage([reading()]);
    expect(accounts.isSignedOut("claude-3")).toBe(true);

    accounts.observeUsage([rejected]);
    accounts.observeUsage([reading()]);
    expect(accounts.isSignedOut("claude-3")).toBe(false);
  });

  it("remembers a hold across a restart without announcing it again", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "signed-out-"));
    directories.push(directory);
    const file = path.join(directory, "signed-out-accounts.json");
    const first = harness();
    const before = await SignedOutAccounts.open({ ...first.options, file });
    before.reportTurnFailure("claude-3", "thread-1", null);
    await before.flush();

    const restarted = harness();
    const after = await SignedOutAccounts.open({ ...restarted.options, file });
    expect(after.isSignedOut("claude-3")).toBe(true);
    after.reportTurnFailure("claude-3", "thread-2", null);
    expect(restarted.signedOut).toEqual([]);
  });

  // Usage checks run before the daemon can push, and an account is announced only once.
  it("keeps an alert raised before anything can send it, and sends it once", () => {
    const alerts = new SignedOutAlerts();
    const sent: SignedOutAlert[] = [];
    const early = { provider: "claude-3", agentId: null };
    const later = { provider: "codex-1", agentId: "thread-1" };

    alerts.raise(early);
    expect(sent).toEqual([]);

    alerts.ready((alert) => sent.push(alert));
    alerts.raise(later);
    expect(sent).toEqual([early, later]);
  });
});
