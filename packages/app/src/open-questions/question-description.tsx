import { useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { LinkedText } from "@/components/ui/linked-text";
import { isNative, isWeb } from "@/constants/platform";
import { ForgeShorthandValueProvider, type ForgeShorthand } from "@/git/forge-shorthand";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { formatQuestionDescriptionBlocks } from "./forge-references";
import { hasMarkdownStructure, questionMarkdown } from "./question-markdown";

/**
 * Renders a question's `why`. Text with any structure (line breaks, lists, emphasis, code,
 * links) is Markdown, in the app's renderer at its compact muted size; a single unstructured
 * paragraph keeps the earlier layout, split at sentence breaks when long. Both link URLs and
 * forge references (#123, owner/repo#12) with the question's own shorthand.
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
  if (hasMarkdownStructure(why)) {
    return <MarkdownDescription why={why} shorthand={shorthand} testID={testID} />;
  }
  return <PlainDescription why={why} shorthand={shorthand} testID={testID} />;
}

function MarkdownDescription({
  why,
  shorthand,
  testID,
}: {
  why: string;
  shorthand?: ForgeShorthand | null;
  testID?: string;
}) {
  const markdown = useMemo(() => questionMarkdown(why), [why]);
  // An agent's text: no image of any form loads; each shows as a link to it.
  const body = <MarkdownRenderer text={markdown} compact muted noImages />;
  return (
    <View testID={testID}>
      {shorthand === undefined ? (
        body
      ) : (
        <ForgeShorthandValueProvider value={shorthand}>{body}</ForgeShorthandValueProvider>
      )}
    </View>
  );
}

/** The earlier layout: paragraphs, single-level bullets, a long paragraph split at sentences. */
function PlainDescription({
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
