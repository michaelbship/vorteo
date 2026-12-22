import { useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useSidebarActionSize } from "@/components/sidebar/use-sidebar-action-size";
import { ChecklistProgressFlower } from "@/task-checklist/progress-flower";
import { useThreadChecklistProgress } from "../state/thread-checklist-progress";

/**
 * A folder sidebar thread's checklist progress, drawn with the sidebar's own progress mark. It sits
 * in the same centered box as the row's other end controls, so it keeps their inset from the edge.
 */
export function ThreadChecklistMark({ serverId, agentId }: { serverId: string; agentId: string }) {
  const progress = useThreadChecklistProgress(serverId, agentId);
  const actionSize = useSidebarActionSize();
  const slotStyle = useMemo(() => [styles.slot, actionSize], [actionSize]);
  if (progress === null) return null;
  return (
    <View style={slotStyle}>
      <ChecklistProgressFlower
        {...progress}
        testID={`folder-thread-progress-${serverId}-${agentId}`}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  slot: { alignItems: "center", justifyContent: "center", flexShrink: 0 },
});
