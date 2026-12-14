import { expect, it } from "vitest";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { localAccountPolicy } from "./bootstrap.js";

it("ranks Host Builders by quota only among accounts the confined launcher can verify", async () => {
  const ids = ["codex", "codex-managed"];
  const definitions = ids.map((provider) => ({
    id: "definition/" + provider,
    providerType: "codex",
    bindings: { host: provider },
    policy: { enabled: true },
  }));
  const now = new Date("2026-12-03T22:00:00Z");
  const settings = MutableDaemonConfigSchema.parse({
    mcp: { injectIntoAgents: false },
    providers: { "codex-managed": { extends: "codex", enabled: true } },
  });
  const policy = localAccountPolicy(
    {
      settings: () => settings,
      serverId: "host",
      readAuthority: async () => ({
        serverId: "host",
        settings: { providerDefinitions: definitions, resourceExclusions: {} },
      }),
      providerSnapshot: async () =>
        ids.map((provider) => ({ provider, enabled: true, status: "ready" })),
      runner: { agentManager: { usageLimitsByProvider: async () => new Map() } },
      factoryAccounts: { profileAccount: () => null },
    },
    "p",
    null,
    async () => ({
      fetchedAt: now.toISOString(),
      providers: ids.map((providerId, index) => ({
        providerId,
        displayName: providerId,
        planLabel: null,
        status: "available",
        windows: [{ id: "session", label: "Session", remainingPct: index === 0 ? 94 : 73 }],
      })),
    }),
    "codex",
    async (id) => (id === "codex-managed" ? "definition/codex-managed" : null),
  );
  const selection = {
    role: "lead" as const,
    providerType: "codex",
    projectId: "p",
    serverId: null,
    profileId: null,
    builder: null,
    runners: {},
    now: () => now,
    candidates: ids.map((local) => ({
      local,
      placed: local,
      definition: "definition/" + local,
      reason: null,
      until: NaN,
    })),
  };
  expect(await policy(selection)).toMatchObject({
    account: "codex-managed",
    accountDefinition: "definition/codex-managed",
  });
  expect(
    await policy({ ...selection, candidates: selection.candidates.slice(0, 1) }),
  ).toHaveProperty("parked");
});
