import { AgentJournalEntrySchema } from "@getpaseo/protocol/agent-journal";
import { z } from "zod";
import { SwitchHistoryEventSchema } from "../agent/profile-switch/history.js";
import { SwitchHistorySegmentHeaderSchema } from "../agent/profile-switch/history-store.js";

/**
 * Only passive history sidecars may be imported with a migrated conversation (B1).
 * Message queues and agent-requests stay backup-only so nothing executes on Host boot.
 */
export type StagedSidecarKind = "journal" | "switch-history";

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
    case "switch-history":
      return validateSwitchHistorySidecar(relPath, agentId, rawBytes);
  }
}
