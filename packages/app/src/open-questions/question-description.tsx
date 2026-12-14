import { useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { LinkedText } from "@/components/ui/linked-text";
import { isNative, isWeb } from "@/constants/platform";
import type { ForgeShorthand } from "@/git/forge-shorthand";
import { formatQuestionDescriptionBlocks } from "./forge-references";

/**
 * Renders a question's `why` description with clean paragraph spacing, structured bullet rows,
 * comfortable line height, and clickable inline URLs and GitHub PR/issue references.
 */
export function QuestionDescription({
  why,
  shorthand,
  testID,
}: {
  why: string;
  shorthand?: ForgeShorthand | null;
  testID?: string;
}) {
  const blocks = useMemo(() => formatQuestionDescriptionBlocks(why), [why]);
  if (blocks.length === 0) return null;

  if (blocks.length === 1 && blocks[0]!.kind === "paragraph") {
    return (
      <LinkedText
        selectable={isNative || undefined}
        style={styles.paragraph}
        shorthand={shorthand}
        testID={testID}
      >
        {blocks[0]!.text}
      </LinkedText>
    );
  }

  return (
    <View style={styles.container} testID={testID}>
      {blocks.map((block, index) => {
        const key = `${index}:${block.kind}:${block.text.slice(0, 24)}`;
        if (block.kind === "bullet") {
          return (
            <View key={key} style={styles.bulletRow}>
              <Text style={styles.bulletMarker}>
                {block.marker === "-" || block.marker === "*" ? "•" : block.marker}
              </Text>
              <LinkedText
                selectable={isNative || undefined}
                style={[styles.paragraph, styles.bulletText]}
                shorthand={shorthand}
              >
                {block.text}
              </LinkedText>
            </View>
          );
        }
        return (
          <LinkedText
            key={key}
            selectable={isNative || undefined}
            style={styles.paragraph}
            shorthand={shorthand}
          >
            {block.text}
          </LinkedText>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    gap: theme.spacing[2],
  },
  paragraph: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    lineHeight: 20,
    ...(isWeb ? { userSelect: "text" as const } : {}),
  },
  bulletRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[1.5],
    paddingLeft: theme.spacing[1],
  },
  bulletMarker: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.base,
    lineHeight: 20,
    flexShrink: 0,
  },
  bulletText: {
    flex: 1,
  },
}));
