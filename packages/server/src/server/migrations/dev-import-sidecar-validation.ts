import { AgentJournalEntrySchema } from "@getpaseo/protocol/agent-journal";
import { z } from "zod";

/**
 * Only passive agent journal sidecars may be imported with a migrated conversation (B1 + Round 6 #8).
 * Message queues, agent-requests, and profile switch history stay backup-only.
 */
export type StagedSidecarKind = "journal";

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

export function validateAgentSidecar(
  kind: StagedSidecarKind,
  relPath: string,
  agentId: string,
  rawBytes: Buffer,
): SidecarValidationResult | SidecarValidationFailure {
  switch (kind) {
    case "journal":
      return validateJournalSidecar(relPath, agentId, rawBytes);
  }
}
