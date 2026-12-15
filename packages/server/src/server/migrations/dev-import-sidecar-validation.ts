import { AgentJournalEntrySchema } from "@getpaseo/protocol/agent-journal";
import { z } from "zod";
import { SwitchHistoryEventSchema } from "../agent/profile-switch/history.js";
import { SwitchHistorySegmentHeaderSchema } from "../agent/profile-switch/history-store.js";
import { AgentRequestReceiptSchema } from "../message-receipts/index.js";
import { queueRecordFileName, QueueRecordSchema } from "../message-queue/store.js";

export type StagedSidecarKind = "journal" | "message-queue" | "agent-request" | "switch-history";

export interface SidecarValidationResult {
  ok: true;
}
export interface SidecarValidationFailure {
  ok: false;
  reason: string;
}

export function validateJournalSidecar(
  relPath: string,
  agentId: string,
  rawBytes: Buffer,
): SidecarValidationResult | SidecarValidationFailure {
  const expectedRel = `agent-journals/${encodeURIComponent(agentId)}.json`;
  if (relPath !== expectedRel) {
    return { ok: false, reason: `journal filename does not match agent ${agentId}` };
  }
  try {
    const parsed = z
      .array(AgentJournalEntrySchema)
      .safeParse(JSON.parse(rawBytes.toString("utf8")));
    return parsed.success ? { ok: true } : { ok: false, reason: "invalid agent journal schema" };
  } catch {
    return { ok: false, reason: "invalid JSON in agent journal" };
  }
}

export function validateMessageQueueSidecar(
  relPath: string,
  agentId: string,
  rawBytes: Buffer,
): SidecarValidationResult | SidecarValidationFailure {
  const expectedRel = `message-queues/${queueRecordFileName(agentId)}`;
  if (relPath !== expectedRel) {
    return { ok: false, reason: `message queue filename does not match agent ${agentId}` };
  }
  try {
    const parsed = QueueRecordSchema.safeParse(JSON.parse(rawBytes.toString("utf8")));
    if (!parsed.success) {
      return { ok: false, reason: "invalid message queue schema" };
    }
    if (parsed.data.snapshot.agentId !== agentId) {
      return { ok: false, reason: "message queue agentId mismatch" };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "invalid JSON in message queue" };
  }
}

export function validateAgentRequestSidecar(
  relPath: string,
  agentId: string,
  rawBytes: Buffer,
): SidecarValidationResult | SidecarValidationFailure {
  if (!/^agent-requests\/[^/]+\.json$/.test(relPath)) {
    return { ok: false, reason: "invalid agent request filename" };
  }
  try {
    const parsed = AgentRequestReceiptSchema.safeParse(JSON.parse(rawBytes.toString("utf8")));
    if (!parsed.success) {
      return { ok: false, reason: "invalid agent request receipt schema" };
    }
    if (parsed.data.agentId !== agentId) {
      return { ok: false, reason: "agent request receipt belongs to a different agent" };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "invalid JSON in agent request receipt" };
  }
}

export function validateSwitchHistorySidecar(
  relPath: string,
  agentId: string,
  rawBytes: Buffer,
): SidecarValidationResult | SidecarValidationFailure {
  const prefix = `agent-switch-history/${agentId}/`;
  if (!relPath.startsWith(prefix)) {
    return { ok: false, reason: `switch history path does not belong to agent ${agentId}` };
  }
  const leaf = relPath.slice(prefix.length);
  if (!leaf || leaf.includes("/")) {
    return { ok: false, reason: "nested switch history path is not allowed" };
  }
  if (leaf.endsWith(".segment.jsonl")) {
    const lines = rawBytes
      .toString("utf8")
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0);
    if (lines.length === 0) {
      return { ok: false, reason: "empty switch history segment" };
    }
    try {
      const header = SwitchHistorySegmentHeaderSchema.safeParse(JSON.parse(lines[0]!));
      if (!header.success) {
        return { ok: false, reason: "invalid switch history segment header" };
      }
      for (let i = 1; i < lines.length; i += 1) {
        const event = SwitchHistoryEventSchema.safeParse(JSON.parse(lines[i]!));
        if (!event.success) {
          return { ok: false, reason: `invalid switch history event at line ${i + 1}` };
        }
      }
      return { ok: true };
    } catch {
      return { ok: false, reason: "invalid JSONL in switch history segment" };
    }
  }
  if (leaf.endsWith(".json")) {
    try {
      const parsed = z
        .array(SwitchHistoryEventSchema)
        .safeParse(JSON.parse(rawBytes.toString("utf8")));
      return parsed.success
        ? { ok: true }
        : { ok: false, reason: "invalid legacy switch history schema" };
    } catch {
      return { ok: false, reason: "invalid JSON in legacy switch history" };
    }
  }
  return { ok: false, reason: "unsupported switch history filename" };
}

export function validateAgentSidecar(
  kind: StagedSidecarKind,
  relPath: string,
  agentId: string,
  rawBytes: Buffer,
): SidecarValidationResult | SidecarValidationFailure {
  switch (kind) {
    case "journal":
      return validateJournalSidecar(relPath, agentId, rawBytes);
    case "message-queue":
      return validateMessageQueueSidecar(relPath, agentId, rawBytes);
    case "agent-request":
      return validateAgentRequestSidecar(relPath, agentId, rawBytes);
    case "switch-history":
      return validateSwitchHistorySidecar(relPath, agentId, rawBytes);
  }
}
