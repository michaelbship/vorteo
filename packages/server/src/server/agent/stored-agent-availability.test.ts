import { describe, expect, test } from "vitest";
import type { AgentSnapshotPayload } from "../messages.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { buildStoredAgentPayload } from "./agent-projections.js";
import type { StoredAgentRecord } from "./agent-storage.js";
import { createStoredAgentAvailability } from "./stored-agent-availability.js";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function storedThread(
  id: string,
  provider: string,
  overrides: Partial<StoredAgentRecord> = {},
): StoredAgentRecord {
  const now = "2026-12-15T00:00:00.000Z";
  return {
    id,
    provider,
    cwd: "/tmp/project",
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
    lastUserMessageAt: null,
    title: id,
    labels: {},
    lastStatus: "closed",
    lastModeId: "default",
    config: { modeId: "default", model: "model" },
    features: [],
    persistence: { provider, sessionId: `${id}-session` },
    requiresAttention: false,
    attentionReason: null,
    attentionTimestamp: null,
    internal: false,
    archivedAt: null,
    ...overrides,
  };
}

/** A daemon whose clients project each batch against the providers it carries. */
function daemon(input: { enabled: string[]; records: StoredAgentRecord[]; live?: string[] }) {
  const enabled = new Set(input.enabled);
  const sent: AgentSnapshotPayload[][] = [];
  const control = {
    reachable: true,
    readable: true,
    listings: 0,
    liveChecks: 0,
    holdListing: null as Promise<void> | null,
    holdSend: null as Promise<void> | null,
  };
  const availability = createStoredAgentAvailability({
    listEnabledProviderIds: () => {
      if (!control.readable) throw new Error("provider registry is rebuilding");
      return [...enabled];
    },
    listStoredRecords: async () => {
      control.listings += 1;
      if (control.holdListing) await control.holdListing;
      return input.records;
    },
    isLive: (agentId) => {
      control.liveChecks += 1;
      return input.live?.includes(agentId) ?? false;
    },
    publish: async ({ records, enabledProviders, signal }) => {
      if (control.holdSend) await control.holdSend;
      if (signal.aborted) return new Set();
      if (!control.reachable) return new Set(records.map((record) => record.provider));
      sent.push(records.map((record) => buildStoredAgentPayload(record, enabledProviders)));
      return new Set();
    },
    logger: createTestLogger(),
  });
  return { enabled, sent, control, availability };
}

function flags(batch: AgentSnapshotPayload[] | undefined) {
  return batch?.map((agent) => [agent.id, agent.providerUnavailable ?? false]);
}

describe("stored thread availability", () => {
  test("turning an account off and on re-sends only its stored threads", async () => {
    const { enabled, sent, availability } = daemon({
      enabled: ["claude", "codex-work-a"],
      live: ["loaded"],
      records: [
        storedThread("closed", "codex-work-a"),
        storedThread("loaded", "codex-work-a"),
        storedThread("archived", "codex-work-a", { archivedAt: "2026-12-15T01:00:00.000Z" }),
        storedThread("internal", "codex-work-a", { internal: true }),
        storedThread("other account", "claude"),
      ],
    });

    await availability.refresh();
    expect(sent).toEqual([]);

    enabled.delete("codex-work-a");
    await availability.refresh();
    enabled.add("codex-work-a");
    await availability.refresh();

    expect(sent.map(flags)).toEqual([[["closed", true]], [["closed", false]]]);
    expect(sent[0]?.[0]?.persistence).toBeNull();
    expect(sent[1]?.[0]?.persistence).toMatchObject({ provider: "codex-work-a" });
  });

  test("plugin providers that register late clear their threads' flag", async () => {
    const { enabled, sent, availability } = daemon({
      enabled: ["claude"],
      records: [storedThread("plugin thread", "acme-plugin")],
    });
    // What a client fetched before the plugin registered.
    expect(buildStoredAgentPayload(storedThread("plugin thread", "acme-plugin"), enabled)).toEqual(
      expect.objectContaining({ providerUnavailable: true }),
    );

    enabled.add("acme-plugin");
    await availability.refresh();

    expect(sent.map(flags)).toEqual([[["plugin thread", false]]]);
  });

  test("overlapping changes end in the final state for every thread", async () => {
    const { enabled, sent, control, availability } = daemon({
      enabled: ["codex-work-a", "codex-work-b"],
      records: [storedThread("on a", "codex-work-a"), storedThread("on b", "codex-work-b")],
    });
    const send = deferred();
    control.holdSend = send.promise;

    enabled.delete("codex-work-a");
    const first = availability.refresh();
    await new Promise<void>((resolve) => setImmediate(resolve));
    // While the first send waits: account a comes back on and account b goes off.
    enabled.add("codex-work-a");
    enabled.delete("codex-work-b");
    const second = availability.refresh();
    send.resolve();
    await Promise.all([first, second]);

    expect(sent.map(flags)).toEqual([
      [["on a", true]],
      [
        ["on a", false],
        ["on b", true],
      ],
    ]);
  });

  test("a failed send is sent again by the next refresh, even with no new change", async () => {
    const { enabled, sent, control, availability } = daemon({
      enabled: ["codex-work-a"],
      records: [storedThread("closed", "codex-work-a")],
    });

    control.reachable = false;
    enabled.delete("codex-work-a");
    await expect(availability.refresh()).resolves.toBeUndefined();
    expect(sent).toEqual([]);

    control.reachable = true;
    await availability.refresh();
    expect(sent.map(flags)).toEqual([[["closed", true]]]);
  });

  test("a failed read of the turned-on providers neither throws nor loses the change", async () => {
    const { enabled, sent, control, availability } = daemon({
      enabled: ["codex-work-a"],
      records: [storedThread("closed", "codex-work-a")],
    });

    control.readable = false;
    enabled.delete("codex-work-a");
    await expect(availability.refresh()).resolves.toBeUndefined();

    control.readable = true;
    await availability.refresh();
    expect(sent.map(flags)).toEqual([[["closed", true]]]);
  });

  test("closing during the storage read stops that pass and every later one", async () => {
    const { enabled, sent, control, availability } = daemon({
      enabled: ["codex-work-a"],
      records: [storedThread("closed", "codex-work-a")],
    });
    const listing = deferred();
    control.holdListing = listing.promise;

    enabled.delete("codex-work-a");
    const running = availability.refresh();
    await new Promise<void>((resolve) => setImmediate(resolve));
    availability.close();
    listing.resolve();
    await running;

    enabled.add("codex-work-a");
    await availability.refresh();

    expect(sent).toEqual([]);
    expect(control.listings).toBe(1);
    expect(control.liveChecks).toBe(0);
  });
});
