import { StyleSheet } from "react-native-unistyles";
import { CONTROL_HEIGHTS } from "@/components/ui/control-geometry";
import { TOUCH_ROW_MIN_HEIGHT } from "@/styles/settings";
import { hoverStyle } from "@/styles/hover";
import type { Theme } from "@/styles/theme";

// Hierarchy follows docs/design.md §3: interface text is `fontSize.base`, hints `sm`;
// labels that name a surface or a group are `medium`, everything inside is `normal`.
// Cards use the settings card (`settingsStyles.card`); these styles only lay out within it.

export const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
export const accentColor = (theme: Theme) => ({ color: theme.colors.accent });
export const onAccentColor = (theme: Theme) => ({ color: theme.colors.accentForeground });
export const successColor = (theme: Theme) => ({ color: theme.colors.statusSuccess });
export const warningColor = (theme: Theme) => ({ color: theme.colors.statusWarning });
/** Chevrons and other small row glyphs. */
export const mutedSmallIcon = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
  size: theme.iconSize.sm,
});

export const styles = StyleSheet.create((theme) => ({
  heading: {
    gap: theme.spacing[1],
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  centered: {
    textAlign: "center",
  },
  lead: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  footnote: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  disabled: {
    opacity: theme.opacity[50],
  },
  cardOn: {
    borderColor: theme.colors.accent,
  },
  cardHoverable: hoverStyle({ backgroundColor: theme.colors.interactionHighlight }),
  cardHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    padding: theme.spacing[3],
  },
  cardHeadText: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[0.5],
  },
  cardTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  cardSubtitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  glyph: {
    width: 32,
    height: 32,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
    alignItems: "center",
    justifyContent: "center",
  },
  // What belongs inside a card sits below a divider.
  inset: {
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
  },
  insetHoverable: hoverStyle({ backgroundColor: theme.colors.interactionHighlight }),
  programRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
  programLabel: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  programCount: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
  statusText: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  errorRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  errorText: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
  },
  tick: {
    width: 20,
    height: 20,
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
    alignItems: "center",
    justifyContent: "center",
  },
  tickRound: {
    borderRadius: theme.borderRadius.full,
  },
  tickOn: {
    backgroundColor: theme.colors.accent,
    borderColor: theme.colors.accent,
  },
  tickPartial: {
    borderColor: theme.colors.accent,
  },
  modeCards: {
    gap: theme.spacing[2],
    flexDirection: { xs: "column", md: "row" },
  },
  modeCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    padding: theme.spacing[3],
    minHeight: { xs: TOUCH_ROW_MIN_HEIGHT, md: CONTROL_HEIGHTS.md.md + theme.spacing[2] * 2 },
    flexGrow: 1,
    flexBasis: { xs: "auto", md: 0 },
  },
  // Rows in a list keep their own height; mode cards grow to share a row.
  projectRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    padding: theme.spacing[3],
    minHeight: { xs: TOUCH_ROW_MIN_HEIGHT, md: CONTROL_HEIGHTS.md.md + theme.spacing[2] * 2 },
  },
  summaryCard: {
    padding: theme.spacing[3],
    gap: theme.spacing[0.5],
  },
  projectHead: {
    flexDirection: "row",
    alignItems: "stretch",
  },
  projectTick: {
    minWidth: { xs: TOUCH_ROW_MIN_HEIGHT, md: CONTROL_HEIGHTS.md.md + theme.spacing[2] * 2 },
    minHeight: { xs: TOUCH_ROW_MIN_HEIGHT, md: CONTROL_HEIGHTS.md.md + theme.spacing[2] * 2 },
    alignItems: "center",
    justifyContent: "center",
  },
  projectOpen: {
    flex: 1,
    minWidth: 0,
    minHeight: { xs: TOUCH_ROW_MIN_HEIGHT, md: CONTROL_HEIGHTS.md.md + theme.spacing[2] * 2 },
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    paddingRight: theme.spacing[3],
  },
  conversationRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    minHeight: { xs: TOUCH_ROW_MIN_HEIGHT, md: CONTROL_HEIGHTS.md.md + theme.spacing[2] * 2 },
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
  },
  rowTitle: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  rowMetaLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  rowMeta: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  panes: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: theme.spacing[2],
  },
  panesArrow: {
    justifyContent: "center",
  },
  pane: {
    flex: 1,
    minWidth: 0,
    padding: theme.spacing[3],
    gap: theme.spacing[2],
  },
  paneLabelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  // A section label, as settings section headers draw theirs.
  sectionLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
  },
  box: {
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    gap: theme.spacing[1],
  },
  boxHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingBottom: theme.spacing[1],
  },
  boxTitle: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  line: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[0.5],
  },
  lineName: {
    flexShrink: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  lineLabel: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  lineValue: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  lineAdded: {
    color: theme.colors.statusSuccess,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  lineArrowed: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  sameLine: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingTop: theme.spacing[1],
  },
  meter: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[0.5],
    paddingBottom: theme.spacing[1.5],
  },
  meterSquare: {
    width: 8,
    height: 8,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface3,
  },
  meterSquareNew: {
    backgroundColor: theme.colors.statusSuccess,
  },
  linkButton: {
    alignSelf: "flex-start",
  },
  knowList: {
    gap: theme.spacing[3],
  },
  knowLine: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  progressTrack: {
    height: 6,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface2,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.accent,
  },
  doneHero: {
    alignItems: "center",
    gap: theme.spacing[2],
    paddingTop: theme.spacing[4],
  },
  doneRing: {
    width: 56,
    height: 56,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.statusSuccessTint,
    alignItems: "center",
    justifyContent: "center",
  },
  resultList: {
    gap: theme.spacing[2],
  },
  resultReason: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
