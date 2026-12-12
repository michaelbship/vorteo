import type { NativeSessionRefusal } from "@getpaseo/protocol/messages";
import type { StoredAgentRecord } from "./agent-storage.js";

/**
 * The program holding a native session open, as far as the daemon can tell. `kind` is a plain
 * string so clients tolerate kinds added later; `program` names an unrecognised executable.
 */
export interface NativeSessionHolder {
  kind:
    | "chatgpt_desktop"
    | "codex_desktop"
    | "vscode_extension"
    | "cursor_extension"
    | "codex_daemon"
    | "codex_cli"
    | "vorteo"
    | "other";
  program?: string;
}

const HOLDER_NAMES: Record<NativeSessionHolder["kind"], string> = {
  chatgpt_desktop: "The ChatGPT desktop app",
  codex_desktop: "The Codex desktop app",
  vscode_extension: "The Codex extension in VS Code",
  cursor_extension: "The Codex extension in Cursor",
  codex_daemon: "Codex's background app server",
  codex_cli: "A Codex session in a terminal",
  vorteo: "Another Vorteo session of this thread",
  other: "Another program",
};

function describeHolder(holder: NativeSessionHolder | null): string {
  if (!holder) return "Another Codex program";
  if (holder.kind === "other" && holder.program) return `Another program (${holder.program})`;
  return HOLDER_NAMES[holder.kind];
}

/**
 * A resume refused because another program writes the native session. Nothing in Vorteo
 * changed; the owner may close that program and retry, or, when `canContinueInCopy`, continue
 * in a copy of the conversation that this daemon writes. The message stands alone for clients
 * that show only text.
 */
export class NativeSessionBusyError extends Error {
  readonly provider: string;
  readonly sessionId: string;
  readonly holder: NativeSessionHolder | null;
  readonly canContinueInCopy: boolean;

  constructor(input: {
    provider: string;
    sessionId: string;
    holder: NativeSessionHolder | null;
    canContinueInCopy: boolean;
    cause?: unknown;
  }) {
    super(
      `${describeHolder(input.holder)} has this conversation open, so Vorteo cannot write to it. ` +
        "Close it there and send again.",
      { cause: input.cause },
    );
    this.name = "NativeSessionBusyError";
    this.provider = input.provider;
    this.sessionId = input.sessionId;
    this.holder = input.holder;
    this.canContinueInCopy = input.canContinueInCopy;
  }
}

/** Rebuild a Codex refusal received from the session host. */
export function hostedNativeSessionBusyError(
  refusal: NativeSessionRefusal,
): NativeSessionBusyError {
  const holder = refusal.holder;
  return new NativeSessionBusyError({
    provider: "codex",
    sessionId: refusal.sessionId,
    canContinueInCopy: refusal.canContinueInCopy === true,
    holder:
      holder && Object.hasOwn(HOLDER_NAMES, holder.kind)
        ? { ...holder, kind: holder.kind as NativeSessionHolder["kind"] }
        : null,
  });
}

/** The busy refusal behind `error`, including one wrapped as another error's cause. */
export function findNativeSessionBusyError(error: unknown): NativeSessionBusyError | null {
  for (let current = error, depth = 0; current && depth < 8; depth++) {
    if (current instanceof NativeSessionBusyError) return current;
    current = current instanceof Error ? current.cause : undefined;
  }
  return null;
}

/**
 * Why a thread may not continue in a native copy, or null when it may. Threads Vorteo governs
 * stay on their own native session; a copy would leave that boundary. The copy request enforces
 * this, and a refusal offers a copy only where it holds.
 */
export function nativeCopyRefusal(record: StoredAgentRecord): string | null {
  if (record.archivedAt) return "Restore this thread before continuing it.";
  if (
    record.config?.factoryCodexBoundary ||
    record.config?.controllerExecutionId ||
    record.owner?.kind === "daemon" ||
    record.internal
  )
    return "This thread is managed by Vorteo and cannot continue in a copy.";
  if (!record.persistence?.sessionId) return "This thread has no saved conversation to copy.";
  if (record.persistence.provider !== record.provider)
    return "This thread's saved conversation belongs to another provider.";
  return null;
}
