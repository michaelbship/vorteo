import { describe, expect, it } from "vitest";
import { readOrderRows } from "./owner-send.js";

// The wall between profiles and the account-order mover: whatever profiles add, the mover's own
// candidate rows for an existing Claude thread stay exactly what they were.
// Provenance: __snapshots__/profile-wall.mover-rows.snap was written with the profile-route
// changes set aside, on f89bde3d2-era code (884d4d37a), SHA-256
// e5c09aaad8f71afd8da5cb93d7c5007027cae15533fb429708df88f78b05e067. It must not change; a
// ".snap" name keeps the formatter, which would rewrite a ".json" file, away from it.
const now = Date.parse("2026-12-10T22:00:00.000Z");
const iso = (minutes: number) => new Date(now + minutes * 60_000).toISOString();

function claudeSignIn(id: string, label: string) {
  return {
    extends: "claude",
    label,
    installationAccountId: `${id}-installation-account`,
    env: { CLAUDE_CONFIG_DIR: `/home/owner/.claude-${id}`, VORTEO_CLAUDE_SIGN_IN: "full" },
  };
}

function reading(providerId: string, planLabel: string, used: number) {
  return {
    providerId,
    displayName: providerId,
    status: "available",
    planLabel,
    fetchedAt: iso(-1),
    details: planLabel.startsWith("Max")
      ? [{ id: "extra_usage", label: "x", value: "Disabled" }]
      : [],
    windows: [
      {
        id: "weekly",
        label: "Weekly",
        usedPct: used,
        remainingPct: 100 - used,
        resetsAt: iso(300),
      },
    ],
    balances: [],
    error: null,
  };
}

const settings = {
  providers: {
    "claude-work": claudeSignIn("work", "Work"),
    "claude-home": claudeSignIn("home", "Home"),
    "codex-work": { extends: "codex", label: "Codex" },
    "gateway-account-studio": { extends: "claude", label: "Studio", gateway: { id: "studio" } },
  },
};
const providers = ["claude-work", "claude-home", "codex-work", "gateway-account-studio"].map(
  (provider) => ({
    provider,
    status: "ready",
    enabled: true,
    models: [
      { provider, id: "claude-sonnet-4-6", label: "Sonnet" },
      { provider, id: "astra", label: "Astra" },
    ],
  }),
);
const usage = {
  fetchedAt: iso(-1),
  providers: [
    reading("claude-work", "Max 20x", 99.5),
    reading("claude-home", "Max 5x", 20),
    reading("codex-work", "pro", 10),
  ],
};
const thread = {
  id: "thread-1",
  provider: "claude-work",
  cwd: "/tmp/wall",
  model: "claude-sonnet-4-6",
  config: {},
};

describe("the account-order mover's rows are untouched by profiles", () => {
  it("gives the same candidate rows for an existing Claude thread", async () => {
    const rows = await readOrderRows({
      options: {
        switchDependencies: {
          agentManager: { isAccountQuotaAllowed: async () => ({ allowed: true }) },
        },
      } as never,
      references: ["claude-work", "claude-home", "codex-work", "gateway-account-studio"],
      thread: thread as never,
      model: "claude-sonnet-4-6",
      settings: settings as never,
      source: settings.providers["claude-work"] as never,
      usage: usage as never,
      providers: providers as never,
      nowMs: now,
    });
    await expect(JSON.stringify(rows, null, 2)).toMatchFileSnapshot(
      "./__snapshots__/profile-wall.mover-rows.snap",
    );
  });
});
