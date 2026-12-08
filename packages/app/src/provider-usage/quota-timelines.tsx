import { memo } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { QUOTA_CELL_GAP, type QuotaCell, type QuotaCellSeries } from "./quota-timeline";
import { MiniLane, MODEL_STRIP_HEIGHT } from "./runway-lane";

/**
 * Each account's lane in miniature with its short name beneath. The name carries the state:
 * red when out, amber when low or nearly out, and brightest for the account to use now.
 * Accessible text lives on the trigger around the cells, which names every account.
 */
export const QuotaCells = memo(function QuotaCells({
  cells,
  cellWidth,
}: {
  cells: readonly QuotaCell[];
  cellWidth: number;
}) {
  // A model's own lower limit is a strip under its account's cell; the least-left model only,
  // as the cell has no room for more. Every cell keeps the strip's room while any has one, so
  // the lanes stay level.
  const strips = cells.some((cell) => cell.series.models.length > 0);
  return (
    <View style={styles.cells} accessibilityElementsHidden importantForAccessibility="no">
      {cells.map((cell) => {
        const { state } = cell.series.runway;
        // Red only when nothing is left; low and nearly out read amber.
        const spent = state === "out";
        const low = state === "low" || state === "critical";
        const model = cell.series.models[0];
        return (
          <View key={cell.key} style={styles.cell} testID={`sidebar-footer-quota-cell-${cell.key}`}>
            <MiniLane runway={cell.series.runway} width={cellWidth} />
            {strips && model ? (
              <MiniLane runway={model.runway} width={cellWidth} height={MODEL_STRIP_HEIGHT} />
            ) : null}
            {strips && !model ? <View style={styles.stripRoom} /> : null}
            <Text
              style={[
                styles.name,
                cell.series.best && styles.best,
                low && styles.low,
                spent && styles.spent,
              ]}
              numberOfLines={1}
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
  low: { color: theme.colors.statusWarning },
  spent: { color: theme.colors.destructive },
  stripRoom: { height: MODEL_STRIP_HEIGHT },
}));
