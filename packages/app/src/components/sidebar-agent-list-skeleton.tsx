import { useMemo } from "react";
import { Animated, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { projectIconRadius } from "@/components/project-icon-view";
import { SkeletonPulse, useSkeletonPulse } from "@/components/ui/skeleton";

const PROJECT_ICON_SIZE = 16;

const SECTION_OPACITIES: readonly number[] = [1, 0.7, 0.4];
const SECTION_KEYS = SECTION_OPACITIES.map((_, i) => `skeleton-section-${i}`);
const ROW_KEYS_BY_SECTION: readonly (readonly string[])[] = SECTION_OPACITIES.map((_, sIdx) =>
  [0, 1, 2].map((r) => `skeleton-row-${sIdx}-${r}`),
);
const ROW_TITLE_STYLE_KEYS = ["rowTitleLong", "rowTitleMedium", "rowTitleWide"] as const;

function SkeletonSection({
  pulse,
  sectionOpacity,
  sectionIdx,
}: {
  pulse: Animated.Value;
  sectionOpacity: number;
  sectionIdx: number;
}) {
  const sectionStyle = useMemo(
    () => [styles.section, { opacity: sectionOpacity }],
    [sectionOpacity],
  );
  return (
    <View style={sectionStyle}>
      <View style={styles.sectionHeader}>
        <SkeletonPulse pulse={pulse} style={styles.chevron} />
        <SkeletonPulse pulse={pulse} style={styles.projectIcon} />
        <SkeletonPulse pulse={pulse} style={styles.sectionTitle} />
      </View>

      <View style={styles.rows}>
        {ROW_KEYS_BY_SECTION[sectionIdx]?.map((key, rowIdx) => (
          <View key={key} style={styles.row}>
            <SkeletonPulse pulse={pulse} style={styles.rowDot} />
            <SkeletonPulse
              pulse={pulse}
              style={styles[ROW_TITLE_STYLE_KEYS[rowIdx % ROW_TITLE_STYLE_KEYS.length]]}
            />
          </View>
        ))}
      </View>
    </View>
  );
}

export function SidebarAgentListSkeleton({
  sections = SECTION_OPACITIES.length,
  testID = "sidebar-agent-list-skeleton",
}: {
  /** Number of pulsing folder/thread groups to show; pass 1 for inline pending-host loading. */
  sections?: number;
  testID?: string;
} = {}) {
  const pulse = useSkeletonPulse();
  const count = Math.max(1, Math.min(SECTION_OPACITIES.length, sections));
  const compact = count < SECTION_OPACITIES.length;

  return (
    <View style={[styles.container, compact && styles.compactContainer]} testID={testID}>
      {SECTION_OPACITIES.slice(0, count).map((sectionOpacity, sectionIdx) => (
        <SkeletonSection
          key={SECTION_KEYS[sectionIdx]}
          pulse={pulse}
          sectionOpacity={sectionOpacity}
          sectionIdx={sectionIdx}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    paddingTop: theme.spacing[2],
    paddingBottom: theme.spacing[4],
  },
  compactContainer: {
    flex: 0,
    paddingTop: theme.spacing[1],
    paddingBottom: theme.spacing[1],
  },
  section: {
    marginHorizontal: theme.spacing[2],
    marginBottom: theme.spacing[2],
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[2],
    marginTop: theme.spacing[1],
    marginBottom: theme.spacing[1],
  },
  chevron: {
    width: 12,
    height: 12,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface2,
  },
  projectIcon: {
    width: PROJECT_ICON_SIZE,
    height: PROJECT_ICON_SIZE,
    // Matches the real icon it stands in for, so the skeleton doesn't change shape on load.
    borderRadius: projectIconRadius(PROJECT_ICON_SIZE),
    backgroundColor: theme.colors.surface2,
  },
  sectionTitle: {
    width: "42%",
    height: 12,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface2,
  },
  rows: {
    gap: theme.spacing[1],
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[2],
    marginLeft: theme.spacing[2],
  },
  rowDot: {
    width: 7,
    height: 7,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface2,
  },
  rowTitleLong: {
    width: "74%",
    height: 12,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface2,
  },
  rowTitleMedium: {
    width: "58%",
    height: 12,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface2,
  },
  rowTitleWide: {
    width: "82%",
    height: 12,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface2,
  },
}));
