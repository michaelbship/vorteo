import { z } from "zod";
import {
  AgentTimelineItemPayloadSchema,
  ProfileSwitchTimelineItemSchema,
} from "@getpaseo/protocol/messages";
import type { AgentStreamEvent, AgentProvider, AgentTimelineItem } from "../agent-sdk-types.js";
import { ownerCommandTimelineId } from "../agent-messages/index.js";
import { jsonSizeFloor, shortenAgentTimelineItem } from "../agent-timeline-content.js";
import type { AgentTimelineRow } from "../agent-timeline-store-types.js";

export const ProfileSwitchRecordSchema = z.object({
  switchedAt: z.string(),
  accountOrderReturnAfter: z.string().nullable().optional(),
  marker: ProfileSwitchTimelineItemSchema,
  /**
   * Set on a switch that carried the native session to another account, until a turn there
   * produces model output: the account may still refuse the conversation once it is used.
   * `failed` records that a turn failed first. The owner may then continue in a new session
   * with recorded context; nothing changes without that choice.
   */
  unconfirmedCarry: z.object({ failed: z.boolean().optional() }).optional(),
  /**
   * The recorded context this switch handed to a new session, between its markers, until that
   * session accepts the message that carries it. Sent as a message, not as instructions, so
   * the provider compacts it with the rest of the conversation.
   */
  pendingContext: z.string().optional(),
  /**
   * What the new session may look up of the thread's earlier history, decided by the daemon at
   * switch time. Absent on switches recorded before history lookups existed.
   */
  historyLookup: z
    .object({
      /** Both accounts reach the same vendor's service, so a lookup exposes nothing new. */
      sameVendor: z.boolean(),
      /**
       * The owner's answer in the app's switch confirmation, counted only from the owner's own
       * connection. Absent when nobody answered: an agent, a tool or the daemon made the move.
       */
      ownerAllowed: z.boolean().optional(),
      /** The owner turned lookups off for the thread. Nothing turns them back on. */
      turnedOffAt: z.string().optional(),
      /**
       * Judged after the fact for a switch recorded before lookups existed, from the accounts it
       * names; nobody could have answered it.
       */
      inferred: z.boolean().optional(),
    })
    .optional(),
});
export type ProfileSwitchRecord = z.infer<typeof ProfileSwitchRecordSchema>;

/** Only a thread's latest switch can wait for confirmation: a later switch replaces its session. */
export function withoutUnconfirmedCarry(record: ProfileSwitchRecord): ProfileSwitchRecord {
  if (!record.unconfirmedCarry) return record;
  const { unconfirmedCarry: _confirmed, ...rest } = record;
  return rest;
}

/** Only a thread's latest switch holds a record to deliver: a later one supplies its own. */
export function withoutPendingContext(record: ProfileSwitchRecord): ProfileSwitchRecord {
  if (record.pendingContext === undefined) return record;
  const { pendingContext: _delivered, ...rest } = record;
  return rest;
}

export const SwitchHistoryEventSchema = z.object({
  timestamp: z.string(),
  turnId: z.string().optional(),
  origin: z.literal("owner-command").optional(),
  item: AgentTimelineItemPayloadSchema,
});
export type SwitchHistoryEvent = z.infer<typeof SwitchHistoryEventSchema>;

/**
 * A tool call saved outside the replay window keeps what ran and how it ended: ids, names,
 * paths and the start of its output. Nothing reads its full output again.
 */
const ARCHIVED_TOOL_CALL_BUDGET = 4 * 1024;

/**
 * The first row of the newest run that fits `budgetBytes`. Row sizes are counted by a floor on
 * their JSON size, so this run is never shorter than the full-size rows `budgetBytes` holds.
 */
function replayWindowStart(rows: readonly AgentTimelineRow[], from: number, budgetBytes: number) {
  let remaining = budgetBytes;
  let index = rows.length;
  while (index > from) {
    remaining -= jsonSizeFloor(rows[index - 1].item);
    if (remaining < 0) break;
    index -= 1;
  }
  return index;
}

/** Messages, plans and every other row stay whole; only a tool call's bulk is shortened. */
function archiveItem(item: AgentTimelineItem): AgentTimelineItem {
  if (item.type !== "tool_call" || item.detail.type === "plan") return item;
  return shortenAgentTimelineItem(item, ARCHIVED_TOOL_CALL_BUDGET);
}

/**
 * Provider history covers only the current native session, which lives in the current
 * account's home. Everything the thread showed before its latest switch, ending with that
 * switch's marker, is retained and replayed first. A switch that carried the native session
 * retains nothing: the session still holds that history, and the next retaining switch stores
 * the rows since the previous retaining one. Each switch retains only the rows after
 * the previous switch's marker; earlier rows already live in that switch's segment.
 *
 * A reload replays at most `replayBytes` from the newest end of the chain, and later switches
 * only move that window forward. Every row the window could hold at full size is saved
 * exactly, so a reload shows what it would have shown from an unshortened segment. Older rows
 * are saved too, every one of them, with their tool calls shortened; a reload can reach the
 * newest few of those now that they are small. That keeps a long thread's segment small
 * enough that no switch is refused for its size.
 */
export function* selectSwitchSegmentEvents(
  rows: readonly AgentTimelineRow[],
  previousSwitchId: string | null,
  record: ProfileSwitchRecord,
  replayBytes = Number.POSITIVE_INFINITY,
): Generator<SwitchHistoryEvent> {
  let start = 0;
  if (previousSwitchId !== null) {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const item = rows[index].item;
      if (item.type === "profile_switch" && item.switchId === previousSwitchId) {
        start = index + 1;
        break;
      }
    }
  }
  const exactFrom = replayWindowStart(rows, start, replayBytes);
  for (let index = start; index < rows.length; index += 1) {
    const row = rows[index];
    const ownerCommand =
      ownerCommandTimelineId(row.item) &&
      (row.item.type === "notification" ||
        (row.item.type === "tool_call" &&
          row.item.name === "owner_command" &&
          row.item.metadata?.ownerCommand === true));
    yield {
      timestamp: row.timestamp,
      ...(ownerCommand ? { origin: "owner-command" as const } : {}),
      ...(row.turnId ? { turnId: row.turnId } : {}),
      item: index < exactFrom ? archiveItem(row.item) : row.item,
    };
  }
  yield { timestamp: record.switchedAt, item: record.marker };
}

/**
 * Splits a thread's switches at its current native session. `carried` is the trailing run of
 * switches that carried that session: it holds their history itself, so they retain no segment.
 * `retained` is the switch before them, whose segment chain holds everything older.
 */
export function splitCarriedSwitches(records: readonly ProfileSwitchRecord[] | undefined): {
  retained: ProfileSwitchRecord | undefined;
  carried: ProfileSwitchRecord[];
} {
  const all = records ?? [];
  let start = all.length;
  while (start > 0 && all[start - 1].marker.nativeSession) start -= 1;
  return { retained: all[start - 1], carried: all.slice(start) };
}

/**
 * A carried native session replays its whole history but not the markers of the switches that
 * carried it. Places each marker before the first provider event recorded after its switch, or
 * at the end. Time only positions markers: no provider event is dropped or repeated.
 */
export async function* insertCarriedSwitchMarkers(
  history: AsyncIterable<AgentStreamEvent> | Iterable<AgentStreamEvent>,
  provider: AgentProvider,
  carried: readonly ProfileSwitchRecord[],
): AsyncGenerator<AgentStreamEvent> {
  let next = 0;
  const marker = (record: ProfileSwitchRecord): AgentStreamEvent => ({
    type: "timeline",
    provider,
    timestamp: record.switchedAt,
    item: record.marker,
  });
  for await (const event of history) {
    if (event.type === "timeline" && event.timestamp) {
      const at = Date.parse(event.timestamp);
      while (next < carried.length && at > Date.parse(carried[next].switchedAt)) {
        yield marker(carried[next]);
        next += 1;
      }
    }
    yield event;
  }
  for (; next < carried.length; next += 1) yield marker(carried[next]);
}

export async function* prependSwitchHistory(
  retained: AsyncIterable<SwitchHistoryEvent> | Iterable<SwitchHistoryEvent> | null,
  provider: AgentProvider,
  history: AsyncIterable<AgentStreamEvent> | Iterable<AgentStreamEvent>,
  retainedOrigins: WeakMap<AgentTimelineItem, boolean>,
): AsyncGenerator<AgentStreamEvent> {
  for await (const event of retained ?? []) {
    retainedOrigins.set(event.item, event.origin === "owner-command");
    yield {
      type: "timeline",
      provider,
      timestamp: event.timestamp,
      ...(event.turnId ? { turnId: event.turnId } : {}),
      item: event.item,
    };
  }
  yield* history;
}
