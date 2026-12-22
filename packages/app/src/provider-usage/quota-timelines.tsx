import { memo } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { QUOTA_CELL_GAP, type QuotaCell, type QuotaCellSeries } from "./quota-timeline";
import { MiniLane } from "./runway-lane";

/**
 * Each account's lane in miniature with its short name beneath. The name stays neutral while the
 * lane itself shows remaining height (including low amber), turning red only when the account is
 * out so low and out never read alike, and brightest for the account to use now.
 * Accessible text lives on the trigger around the cells, which names every account.
 */
export const QuotaCells = memo(function QuotaCells({
  cells,
  cellWidth,
}: {
  cells: readonly QuotaCell[];
  cellWidth: number;
}) {
  return (
    <View style={styles.cells} accessibilityElementsHidden importantForAccessibility="no">
      {cells.map((cell) => {
        const { state } = cell.series.runway;
        return (
          <View key={cell.key} style={styles.cell} testID={`sidebar-footer-quota-cell-${cell.key}`}>
            {/* A model the account limits on its own is the same thin dashed line as in the panel. */}
            <MiniLane
              runway={cell.series.runway}
              width={cellWidth}
              models={cell.series.models}
              testID={`sidebar-footer-quota-lane-${cell.key}`}
            />
            <Text
              style={[
                styles.name,
                cell.series.best && styles.best,
                state === "out" && styles.spent,
              ]}
              numberOfLines={1}
              testID={`sidebar-footer-quota-label-${cell.key}`}
            >
              {cell.label}
            </Text>
          </View>
        );
      })}
    </View>
  );
});

/** "Claude 1, 18% left · resets Tue 10:40 PM. Codex, Out until 11:00 PM." */
export function quotaCellsLabel(series: readonly QuotaCellSeries[]): string {
  return series.map((entry) => `${entry.name}, ${entry.summary}`).join(". ");
}

const styles = StyleSheet.create((theme) => ({
  cells: { flexDirection: "row", alignItems: "flex-end", gap: QUOTA_CELL_GAP },
  cell: { gap: 1 },
  name: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: 8,
    lineHeight: 9,
    fontVariant: ["tabular-nums"],
  },
  best: { color: theme.colors.foreground, fontWeight: theme.fontWeight.semibold },
  spent: { color: theme.colors.destructive, fontWeight: theme.fontWeight.semibold },
}));
