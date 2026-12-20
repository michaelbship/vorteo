import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  START_FROM_FOLDER,
  START_FROM_FOLDER_ABOVE,
  START_FROM_NONE,
  START_FROM_PICKED,
  START_FROM_STARTING_PLACE,
  START_SKIPPED,
  START_UNAVAILABLE,
} from "@/folders-view/dialogs/words";
import type { FolderStart } from "./use-folder-start";

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);
}

/** One line for where the place came from, then one for each place passed over. */
export function folderStartLines({ start, folderName }: FolderStart): string[] {
  const { place } = start;
  const path = place.place?.path ?? "";
  const source = {
    picked: fill(START_FROM_PICKED, { path }),
    folder: fill(START_FROM_FOLDER, { path }),
    "folder-above": fill(START_FROM_FOLDER_ABOVE, {
      path,
      folder: place.folderId === null ? "" : folderName(place.folderId),
    }),
    "starting-place": fill(START_FROM_STARTING_PLACE, { path }),
    none: START_FROM_NONE,
  }[place.source];
  return [
    source,
    ...start.unavailable.map((entry) => fill(START_UNAVAILABLE, { path: entry.path })),
    ...place.skipped.map((entry) => fill(START_SKIPPED, { folder: folderName(entry.folderId) })),
  ];
}

/** Nothing outside folder mode. */
export function FolderStartLines({ folderStart }: { folderStart: FolderStart | null }) {
  if (folderStart === null) return null;
  return (
    <View style={styles.lines} testID="new-thread-place-lines">
      {folderStartLines(folderStart).map((line) => (
        <Text key={line} role="status" style={styles.line}>
          {line}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  lines: {
    gap: theme.spacing[1],
  },
  line: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
