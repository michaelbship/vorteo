import { describe, expect, it } from "vitest";
import type {
  HostSourceImportInput,
  HostSourceImportItem,
} from "@getpaseo/client/internal/daemon-client";
import {
  checkSummary,
  chosenDestinations,
  folderImportOutcome,
  heldRefusalRows,
  omissionCounts,
  planSummary,
  requestForBringIn,
  verifyThroughDaemon,
  type FolderVerifierClient,
} from "./folder-model";

const BILLING = "/Users/invented/work/billing";
const NOTES = "/Users/invented/notes";

function imported(id: string, extra: Partial<HostSourceImportItem> = {}): HostSourceImportItem {
  return {
    id,
    title: `Chat ${id}`,
    sourceCwd: BILLING,
    outcome: "imported",
    agentId: `agent-${id}`,
    providerId: "claude-account-second",
    destination: "/work/billing",
    verified: true,
    ...extra,
  };
}

/** A daemon that answers from a table of what it holds; a missing row is a thread it lacks. */
function daemonHolding(threads: Record<string, Record<string, unknown> | null>) {
  const asked: string[] = [];
  const client: FolderVerifierClient = {
    async fetchAgentTimeline(agentId) {
      asked.push(agentId);
      const thread = threads[agentId];
      if (!thread) return { agent: null, window: { maxSeq: 0 } };
      return {
        agent: {
          provider: "claude-account-second",
          cwd: "/work/billing",
          persistence: { provider: "claude-account-second", sessionId: agentId.slice(6) },
          importHold: { since: "2026-12-10T18:00:00.000Z", source: "personal-mac" },
          currentModeId: "default",
          archivedAt: null,
          ...thread,
        } as never,
        window: { maxSeq: (thread.maxSeq as number | undefined) ?? 12 },
      };
    },
  };
  return { client, asked };
}

describe("folder import, checked by asking the daemon", () => {
  it("counts a thread as brought in only when the daemon holds it as chosen, held, with history", async () => {
    const items = [
      imported("a"),
      imported("b"),
      imported("c"),
      imported("d"),
      imported("e"),
      { ...imported("f"), outcome: "skipped", reason: "in_vorteo", agentId: undefined },
    ];
    const { client, asked } = daemonHolding({
      "agent-a": {},
      // The importer said yes, but the daemon has it on another account.
      "agent-b": { provider: "claude" },
      // Lifted already, or never held.
      "agent-c": { importHold: { since: "2026-12-10T18:00:00.000Z", liftedAt: "2026-12-10" } },
      "agent-d": { maxSeq: 0 },
      // The daemon does not hold it at all.
      "agent-e": null,
    });

    const checked = await verifyThroughDaemon(client, items);

    expect(asked.sort()).toEqual(["agent-a", "agent-b", "agent-c", "agent-d", "agent-e"]);
    expect(checked.map((result) => [result.id, result.confirmed, result.failed])).toEqual([
      ["a", true, []],
      ["b", false, ["chosen_account"]],
      ["c", false, ["held"]],
      ["d", false, ["history"]],
      ["e", false, ["thread_exists"]],
    ]);
  });
});

it("sends the reviewed account and only the threads that the host said would come in", () => {
  const choices = [{ sourceCwd: BILLING, destination: "/work/billing", providerId: "claude" }];
  const request: HostSourceImportInput = {
    listingId: "listing",
    dryRun: true,
    settings: "own",
    conversationIds: ["ready", "open-elsewhere"],
    destinations: chosenDestinations(choices),
  };
  const plan = planSummary([
    imported("ready", { outcome: "will_import", providerId: "claude" }),
    imported("open-elsewhere", { outcome: "skipped", reason: "still_open" }),
  ]);
  choices[0] = { sourceCwd: BILLING, destination: "/other", providerId: "claude-second" };

  expect(requestForBringIn({ request, plan })).toEqual({
    ...request,
    dryRun: false,
    conversationIds: ["ready"],
    destinations: [{ sourceCwd: BILLING, destination: "/work/billing", providerId: "claude" }],
  });
});

it("distinguishes a rejected import from a finished import with skipped threads", () => {
  const skipped = imported("changed", { outcome: "skipped", reason: "changed" });
  const reply = { requestId: "import", dryRun: false, error: null };
  expect([
    folderImportOutcome({ ...reply, code: "listing_expired", items: [] }),
    folderImportOutcome({ ...reply, code: null, items: [imported("ready"), skipped] }),
  ]).toEqual([
    { kind: "refused", code: "listing_expired" },
    { kind: "finished", problems: [{ id: "changed", title: skipped.title, reason: "changed" }] },
  ]);
});

it("groups omitted transcript content into labels without exposing internal kinds", () => {
  expect(
    Object.fromEntries(
      omissionCounts({
        "off-path": 2,
        "block:thinking": 3,
        "block:redacted_thinking": 1,
        "user:compaction-summary-shown": 6,
        constructor: 5,
      }),
    ),
  ).toEqual({ otherBranch: 2, thinking: 4, other: 5 });
});

describe("folder import, the Check screen", () => {
  const conversations = [
    { id: "1", sourceCwd: BILLING, status: "ready", sizeBytes: 10, versionTested: true },
    { id: "2", sourceCwd: BILLING, status: "ready", sizeBytes: 10, versionTested: false },
    { id: "3", sourceCwd: NOTES, status: "ready", sizeBytes: 10, versionTested: true },
    { id: "4", sourceCwd: NOTES, status: "too_large", sizeBytes: 90_000_000 },
    { id: "5", sourceCwd: NOTES, status: "other_service", sizeBytes: 10 },
  ].map((conversation) =>
    Object.assign({ title: null, lastActivityAt: "2026-12-01T00:00:00.000Z" }, conversation),
  );

  it("sends only the projects the owner gave a folder and an account, and never guesses one", () => {
    expect(
      chosenDestinations([
        { sourceCwd: BILLING, destination: "/work/billing", providerId: "claude" },
        { sourceCwd: NOTES, destination: "", providerId: "claude" },
        { sourceCwd: "/Users/invented/x", destination: "/work/x", providerId: null },
      ]),
    ).toEqual([{ sourceCwd: BILLING, destination: "/work/billing", providerId: "claude" }]);
  });

  it("lists what cannot come in, with sizes, and the chats from versions nobody measured", () => {
    const summary = checkSummary(
      conversations,
      ["1", "2", "3", "4", "5"],
      [{ sourceCwd: BILLING, destination: "/work/billing", providerId: "claude" }],
    );
    expect(summary.coming).toEqual(["1", "2"]);
    expect(summary.noDestination).toEqual(["3"]);
    expect(summary.tooLarge).toEqual([{ id: "4", sizeBytes: 90_000_000 }]);
    expect(summary.otherReasons).toEqual([{ id: "5", reason: "other_service" }]);
    expect(summary.untestedVersion).toEqual(["2"]);
  });
});

describe("folder import, what the dry run says", () => {
  it("counts what comes in by account, and adds up what each copy leaves out, by kind", () => {
    const summary = planSummary([
      imported("a", { outcome: "will_import", leftOut: { attachment: 3, "block:thinking": 1 } }),
      imported("b", { outcome: "will_import", providerId: "claude", leftOut: { attachment: 2 } }),
      { ...imported("c"), outcome: "skipped", reason: "not_importable", agentId: undefined },
      { ...imported("d"), outcome: "skipped", reason: "copy_without_thread", agentId: undefined },
    ]);
    expect(summary.coming).toEqual(["a", "b"]);
    expect(summary.perAccount).toEqual({ "claude-account-second": 1, claude: 1 });
    expect(summary.leftOutKinds).toEqual({ attachment: 5, "block:thinking": 1 });
    expect(summary.notComing).toEqual([
      { id: "c", reason: "not_importable" },
      { id: "d", reason: "copy_without_thread" },
    ]);
  });
});

it("counts a left-out kind named like an object's own key as a number", () => {
  const summary = planSummary([
    { id: "a", title: "A", sourceCwd: "/x", outcome: "will_import", leftOut: { constructor: 2 } },
  ]);
  expect(summary.leftOutKinds.constructor).toBe(2);
});

it("shows one refusal line per entry only while the host supports it and the thread is held", () => {
  const hold = {
    since: "2026-12-01",
    refused: [
      { kind: "future_kind", from: "Notes", count: 1 },
      { kind: "schedule", from: "Daily summary", count: 3 },
      { kind: "worker", from: "Research", count: 1 },
      { kind: "thread", from: "", count: 2 },
      { kind: "schedule", from: "", count: 3 },
      { kind: "worker", from: " \n ", count: 1 },
      { kind: "others", from: "", count: 8 },
    ],
  };
  expect(heldRefusalRows({ supported: false, hold })).toEqual([]);
  expect(heldRefusalRows({ supported: true, hold: { since: hold.since } })).toEqual([]);
  expect(heldRefusalRows({ supported: true, hold: { ...hold, liftedAt: "2026-12-02" } })).toEqual(
    [],
  );
  expect(heldRefusalRows({ supported: true, hold })).toEqual([
    { kind: "thread", from: "Notes", count: 1 },
    { kind: "schedule", from: "Daily summary", count: 3 },
    { kind: "worker", from: "Research", count: 1 },
    { kind: "untitledThread", from: "", count: 2 },
    { kind: "untitledSchedule", from: "", count: 3 },
    { kind: "untitledWorker", from: "", count: 1 },
    { kind: "others", from: "", count: 8 },
  ]);
});
