import { createContext, useContext, useMemo, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { StreamItem } from "@/types/stream";
import type { Agent } from "@/stores/session-store";
import { useStableEvent } from "@/hooks/use-stable-event";

import { rewindConfirmation, type RewindChoice } from "./rewind-mode";
import type { RewindMode } from "./use-rewind-capabilities";

interface Timeline {
  confirmation: (mode: RewindMode, id?: string) => RewindChoice | null;
  faded: ReadonlySet<string>;
  busy: boolean;
}
export const RewindTimeline = createContext<Timeline | null>(null);
export const FadedMessage = createContext(false);

export function useRewindTimeline(
  items: readonly StreamItem[],
  detached: boolean,
  enabled: boolean,
  progress: Agent["rewind"],
) {
  const confirmation = useStableEvent((mode: RewindMode, id?: string) =>
    rewindConfirmation(items, detached, mode, id),
  );
  const target = progress?.mode === "files" ? undefined : progress?.messageId;
  const busy = Boolean(progress);
  const fadingItems = target ? items : null;
  return useMemo(() => {
    if (!enabled) return null;
    const faded = new Set<string>();
    if (fadingItems) {
      const index = fadingItems.findIndex(
        (item) => item.kind === "user_message" && item.messageId === target,
      );
      if (index >= 0) for (const item of fadingItems.slice(index)) faded.add(item.id);
    }
    return { confirmation, faded, busy };
  }, [enabled, fadingItems, target, confirmation, busy]);
}

// Retained history rows consume context directly so the fade also updates offscreen rows.
export function RewindRow({ id, children }: { id: string; children: ReactNode }) {
  const faded = useContext(RewindTimeline)?.faded.has(id);
  if (!faded) return children;
  return (
    <FadedMessage.Provider value>
      <View style={styles.faded} pointerEvents="none">
        {children}
      </View>
    </FadedMessage.Provider>
  );
}

const styles = StyleSheet.create((theme) => ({ faded: { opacity: theme.opacity[50] } }));
