import type { RewindMode } from "./use-rewind-capabilities";

export function shouldRestoreComposerForRewindMode(mode: RewindMode): boolean {
  return mode === "conversation" || mode === "both";
}

export interface RewindChoice {
  mode: RewindMode;
  later: number | null;
}

export function rewindConfirmation(
  items: readonly { kind: string; messageId?: string }[],
  detached: boolean,
  mode: RewindMode,
  id?: string,
): RewindChoice | null {
  if (detached || !id) return { mode, later: null };
  let later = 0;
  let hasLaterPrompt = false;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === "user_message") {
      if (item.messageId === id) {
        return mode === "conversation" && !hasLaterPrompt ? null : { mode, later };
      }
      hasLaterPrompt = true;
      later++;
    } else if (item.kind === "assistant_message") {
      later++;
    }
  }
  return { mode, later: null };
}
