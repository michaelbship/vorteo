import type { AgentQuestion } from "@getpaseo/protocol/agent-questions";
import { Eye } from "lucide-react-native";
import { useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { isNative, isWeb } from "@/constants/platform";
import type { Theme } from "@/styles/theme";
import { questionReviewNotes, questionReviewTrail } from "./model";

const ThemedEyeIcon = withUnistyles(Eye);
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundExtraMuted });

/**
 * Calm review breadcrumb shown on promoted questions that climbed through one or more supervisors.
 * Renders nothing for direct/solo questions with no supervisor escalation trail.
 */
export function QuestionReviewTrail({
  question,
  testIDPrefix,
}: {
  question: AgentQuestion;
  testIDPrefix: string;
}) {
  const trail = useMemo(() => questionReviewTrail(question), [question]);
  const notes = useMemo(() => questionReviewNotes(question), [question]);
  if (!trail) return null;
  return (
    <View style={styles.container} testID={`${testIDPrefix}-review-trail-${question.id}`}>
      <View style={styles.trailRow}>
        <ThemedEyeIcon size={13} uniProps={mutedIcon} />
        <Text selectable={isNative || undefined} style={styles.trailText}>
          {trail}
        </Text>
      </View>
      {notes.map((entry, index) => (
        <Text
          key={entry.key}
          selectable={isNative || undefined}
          style={styles.noteText}
          testID={`${testIDPrefix}-review-note-${question.id}-${index}`}
        >
          <Text style={styles.noteReviewer}>{`${entry.reviewer}: `}</Text>
          {entry.note}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    gap: theme.spacing[0.5],
  },
  trailRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  trailText: {
    flex: 1,
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm,
    ...(isWeb ? { userSelect: "text" as const } : {}),
  },
  noteText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    ...(isWeb ? { userSelect: "text" as const } : {}),
  },
  noteReviewer: {
    color: theme.colors.foregroundExtraMuted,
    fontWeight: theme.fontWeight.medium,
  },
}));
