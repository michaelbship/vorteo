import { Tooltip, TooltipTrigger, TooltipContent, TooltipText } from "@/components/ui/tooltip";
import { CardTileContext } from "./card-grid";
import { CompactCountBadgeContext } from "@/components/ui/count-badge";
import { TruncatedText } from "@/components/ui/truncated-text";
import { SidebarSurfaceContext } from "@/styles/surface-backdrop";
import { useCallback, useMemo, useState, useContext, useEffect, type ReactNode } from "react";
import { Pressable, Text, View, type LayoutChangeEvent } from "react-native";
import { ChevronDown, ChevronRight } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useVortonTouch } from "@/vorton-touch";
import { useIsDockedChrome } from "@/appearance/shape";
import { hoverStyle } from "@/styles/hover";
import {
  TASK_CARD_ICON_CENTER,
  TASK_CARD_TOUCH_ICON_CENTER,
  TaskCardHeaderHoverContext,
  taskCardStyles,
} from "./task-card-styles";

const Down = withUnistyles(ChevronDown, (theme) => ({ color: theme.colors.foregroundMuted }));
const Right = withUnistyles(ChevronRight, (theme) => ({ color: theme.colors.foregroundMuted }));
const DownCalm = withUnistyles(ChevronDown, (theme) => ({
  color: theme.colors.foregroundExtraMuted,
}));
const RightCalm = withUnistyles(ChevronRight, (theme) => ({
  color: theme.colors.foregroundExtraMuted,
}));

function renderDisclosureArrow(expanded: boolean, sidebarRow?: boolean) {
  if (expanded) return sidebarRow ? <DownCalm size={16} /> : <Down size={16} />;
  return sidebarRow ? <RightCalm size={16} /> : <Right size={16} />;
}

function renderTrailing(trailing: ReactNode, compact: boolean) {
  return compact ? null : trailing;
}

function CardDisclosureHint({
  enabled,
  label,
  children,
}: {
  enabled: boolean;
  label: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const reveal = useCallback(() => setOpen(true), []);
  useEffect(() => {
    if (!enabled) setOpen(false);
  }, [enabled]);
  return (
    <Tooltip
      open={enabled && open}
      onOpenChange={setOpen}
      enabledOnDesktop={enabled}
      enabledOnMobile={enabled}
    >
      <TooltipTrigger asChild passive onLongPress={reveal}>
        {children}
      </TooltipTrigger>
      <TooltipContent side="top" offset={8}>
        <TooltipText label={label} />
      </TooltipContent>
    </Tooltip>
  );
}

/** A tag after the title, in a full and a short wording; `measure` is the full one, unlabelled. */
export interface DisclosureTitleTag {
  full: ReactNode;
  short: ReactNode;
  measure: ReactNode;
}

type TagSize = "natural" | "actual" | "full" | "slot";

/**
 * Whether the short tag shows: only when the whole title and the full tag cannot share the room
 * that the title and the tag's slot take together, so the tag shortens before the title truncates.
 */
function useTitleTagFit(active: boolean) {
  const [sizes, setSizes] = useState<Record<TagSize, number>>({
    natural: 0,
    actual: 0,
    full: 0,
    slot: 0,
  });
  const on = useMemo(() => {
    const report = (key: TagSize) => (event: LayoutChangeEvent) => {
      const width = event.nativeEvent.layout.width;
      setSizes((current) => (current[key] === width ? current : { ...current, [key]: width }));
    };
    return {
      natural: report("natural"),
      actual: report("actual"),
      full: report("full"),
      slot: report("slot"),
    };
  }, []);
  const measured = sizes.natural > 0 && sizes.actual > 0 && sizes.full > 0 && sizes.slot > 0;
  const short = measured && sizes.natural + sizes.full > sizes.actual + sizes.slot + 0.5;
  return { on, onActual: active ? on.actual : undefined, short };
}

/** The tag after the title, with an unseen copy of the title and full tag to measure them. */
function TitleTag({
  tag,
  title,
  titleStyle,
  fit,
}: {
  tag: DisclosureTitleTag | undefined;
  title: string;
  titleStyle: ReturnType<typeof titleTextStyle>;
  fit: ReturnType<typeof useTitleTagFit>;
}) {
  if (!tag) return null;
  return (
    <>
      <View style={styles.titleTag} onLayout={fit.on.slot}>
        {fit.short ? tag.short : tag.full}
      </View>
      <View
        style={styles.measure}
        pointerEvents="none"
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <View style={styles.measureRow}>
          <Text
            style={[titleStyle, styles.measureItem]}
            numberOfLines={1}
            onLayout={fit.on.natural}
          >
            {title}
          </Text>
          <View style={styles.measureItem} onLayout={fit.on.full}>
            {tag.measure}
          </View>
        </View>
      </View>
    </>
  );
}

function titleTextStyle(sidebarRow: boolean | undefined) {
  return [taskCardStyles.heading, sidebarRow && styles.sidebarRowTitle];
}

function disclosureLayout(
  tile: React.ContextType<typeof CardTileContext>,
  width: number,
  metadataWidth: number,
) {
  const compact = tile.compact ? tile.width < 190 : width < 132 + metadataWidth;
  return {
    compact,
    stacked: tile.compact && tile.width < 100,
    hideMetadata: !tile.compact && width < 48 + metadataWidth,
    compactTile: tile.compact && compact,
  };
}

function triggerStyle({
  sidebarRow,
  hoverless,
  touch,
  compactTile,
  stacked,
  docked = false,
}: {
  sidebarRow?: boolean;
  hoverless?: boolean;
  touch: boolean;
  compactTile: boolean;
  stacked: boolean;
  docked?: boolean;
}) {
  return [
    taskCardStyles.accordionTrigger,
    docked && !touch && !sidebarRow && taskCardStyles.dockedAccordionTrigger,
    styles.trigger,
    sidebarRow && !touch && styles.sidebarRowTrigger,
    !hoverless && styles.hoverable,
    touch && taskCardStyles.touchAccordionTrigger,
    touch && styles.touchTrigger,
    compactTile && styles.compactTrigger,
    stacked && styles.stackedTrigger,
  ];
}

function renderCountBadge(count: ReactNode, countLayout: { compact: boolean; narrow: boolean }) {
  return count ? (
    <CompactCountBadgeContext value={countLayout}>{count}</CompactCountBadgeContext>
  ) : null;
}

function CardDisclosureTrailingMetadata({
  trailing,
  count,
  countLayout,
  compactTile,
  stacked,
  hideMetadata,
  testID,
  onLayout,
}: {
  trailing: ReactNode;
  count: ReactNode;
  countLayout: { compact: boolean; narrow: boolean };
  compactTile: boolean;
  stacked: boolean;
  hideMetadata: boolean;
  testID: string;
  onLayout: (event: LayoutChangeEvent) => void;
}) {
  if (!count && !trailing) return null;
  return (
    <View
      onLayout={onLayout}
      style={[
        styles.metadata,
        compactTile && styles.compactMetadata,
        stacked && styles.stackedMetadata,
        hideMetadata && styles.collapsed,
      ]}
      testID={`${testID}-metadata`}
    >
      {renderTrailing(trailing, compactTile)}
      {renderCountBadge(count, countLayout)}
    </View>
  );
}

/** Counts stay at the trailing edge inside the complete heading hover target, highlighted by CSS hover. */
export function CardDisclosure({
  title,
  status,
  expanded,
  onPress,
  count,
  countPlacement = "trailing",
  testID,
  icon,
  trailing,
  compactIndicator,
  sidebarRow,
  hoverless,
  titleTag,
}: {
  title: string;
  status?: string;
  expanded: boolean;
  onPress: () => void;
  count?: ReactNode;
  /** Places the count badge at the trailing edge (default) or immediately left of the chevron. */
  countPlacement?: "trailing" | "beforeArrow";
  testID: string;
  icon: ReactNode;
  trailing?: ReactNode;
  /** Replaces the icon and count in a collapsed tile, for example to show live activity. */
  compactIndicator?: ReactNode;
  /** Uses sidebar row hover margins and height inside a 44px footer accordion band. */
  sidebarRow?: boolean;
  /** Suppresses the trigger's own hover fill when a full-width parent row owns the hover pill. */
  hoverless?: boolean;
  /** A tag after the title that shortens before the title truncates, such as "Update ready". */
  titleTag?: DisclosureTitleTag;
}) {
  const touch = useVortonTouch();
  const docked = useIsDockedChrome();
  const tile = useContext(CardTileContext);
  const parentOwnsHover = useContext(TaskCardHeaderHoverContext);
  const [width, setWidth] = useState(Infinity);
  const [metadataWidth, setMetadataWidth] = useState(0);
  const measure = useCallback((event: LayoutChangeEvent) => {
    if (event.nativeEvent.layout.width > 0) setWidth(event.nativeEvent.layout.width);
  }, []);
  const measureMetadata = useCallback((event: LayoutChangeEvent) => {
    if (event.nativeEvent.layout.width > 0) setMetadataWidth(event.nativeEvent.layout.width);
  }, []);
  // Reserve the icon, insets and gaps before admitting text or trailing chips.
  const { compact, stacked, hideMetadata, compactTile } = disclosureLayout(
    tile,
    width,
    metadataWidth,
  );
  const activeTitleTag = compact ? undefined : titleTag;
  const tagFit = useTitleTagFit(Boolean(activeTitleTag));
  const countLayout = useMemo(
    () => ({ compact: tile.compact, narrow: compactTile }),
    [tile.compact, compactTile],
  );
  const label = status ? `${title} (${status})` : title;
  const indicator = compactTile ? compactIndicator : null;
  const beforeArrowCount = !indicator && countPlacement === "beforeArrow" ? count : null;
  const trailingCount = !indicator && countPlacement !== "beforeArrow" ? count : null;
  const accessibilityState = useMemo(() => ({ expanded }), [expanded]);
  return (
    <View style={styles.hoverTarget} onLayout={measure}>
      <CardDisclosureHint enabled={!expanded} label={label}>
        <Pressable
          style={triggerStyle({
            sidebarRow,
            hoverless: hoverless || parentOwnsHover,
            touch,
            compactTile,
            stacked,
            docked,
          })}
          accessibilityRole="button"
          accessibilityLabel={label}
          aria-expanded={expanded}
          accessibilityState={accessibilityState}
          onPress={onPress}
          testID={testID}
        >
          {indicator ?? icon}
          <TruncatedText
            tooltipLabel={expanded ? label : ""}
            style={[
              taskCardStyles.heading,
              sidebarRow && styles.sidebarRowTitle,
              styles.title,
              compact && styles.collapsed,
            ]}
            numberOfLines={1}
            onLayout={tagFit.onActual}
            testID={`${testID}-title`}
          >
            {title}
            {status ? (
              <Text style={styles.status} testID={`${testID}-status`}>
                {" "}
                ({status})
              </Text>
            ) : null}
          </TruncatedText>
          {beforeArrowCount ? (
            <View style={compact && styles.collapsed}>
              {renderCountBadge(beforeArrowCount, countLayout)}
            </View>
          ) : null}
          <View testID={`${testID}-arrow`} style={[styles.arrow, compact && styles.collapsed]}>
            {renderDisclosureArrow(expanded, sidebarRow)}
          </View>
          <TitleTag
            tag={activeTitleTag}
            title={title}
            titleStyle={titleTextStyle(sidebarRow)}
            fit={tagFit}
          />
          {indicator ? null : (
            <CardDisclosureTrailingMetadata
              trailing={trailing}
              count={trailingCount}
              countLayout={countLayout}
              compactTile={compactTile}
              stacked={stacked}
              hideMetadata={hideMetadata}
              testID={testID}
              onLayout={measureMetadata}
            />
          )}
        </Pressable>
      </CardDisclosureHint>
    </View>
  );
}
/**
 * Non-expanding sidebar footer section row that matches `GlobalCard` / `CardDisclosure`
 * (`Live previews`, `Open questions`) in leading icon size and alignment, left-aligned muted
 * title, right-aligned count badge, row height, and hover highlight, without an accordion toggle.
 * A right-facing arrow sits where a section's fold arrow would, marking it as navigation.
 */
export function SidebarSectionButton({
  title,
  icon,
  count,
  accessibilityLabel,
  accessibilityHint,
  onPress,
  testID,
}: {
  title: string;
  icon: ReactNode;
  count?: ReactNode;
  accessibilityLabel: string;
  accessibilityHint?: string;
  onPress: () => void;
  testID: string;
}) {
  const touch = useVortonTouch();
  return (
    <SidebarSurfaceContext.Provider value>
      <View style={[taskCardStyles.header, touch && taskCardStyles.touchHeader]}>
        <View style={styles.hoverTarget}>
          <Pressable
            style={triggerStyle({ sidebarRow: true, touch, compactTile: false, stacked: false })}
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel}
            accessibilityHint={accessibilityHint}
            onPress={onPress}
            testID={testID}
          >
            {icon}
            <TruncatedText
              tooltipLabel={title}
              style={[taskCardStyles.heading, styles.sidebarRowTitle, styles.title]}
              numberOfLines={1}
              testID={`${testID}-title`}
            >
              {title}
            </TruncatedText>
            <View testID={`${testID}-arrow`} style={styles.arrow}>
              <RightCalm size={16} />
            </View>
            {count ? (
              <View style={styles.metadata} testID={`${testID}-metadata`}>
                {count}
              </View>
            ) : null}
          </Pressable>
        </View>
      </View>
    </SidebarSurfaceContext.Provider>
  );
}

/** Keep local drafts and row state mounted while the card is folded. */
export function CollapsibleCardBody({
  expanded,
  testID,
  children,
}: {
  expanded: boolean;
  testID: string;
  children: ReactNode;
}) {
  return (
    <View style={[styles.body, !expanded && styles.collapsed]} testID={testID}>
      {children}
    </View>
  );
}
const styles = StyleSheet.create((theme) => ({
  hoverTarget: { flex: 1, minWidth: 0 },
  trigger: {
    // Card headers hover like sidebar rows: the same quiet fill and row radius.
    borderRadius: theme.borderRadius.lg,
    paddingLeft: TASK_CARD_ICON_CENTER - 10,
    paddingRight: theme.spacing[2],
  },
  // Fits inside a 44px accordion band with 4px top/bottom margin so the rounded hover pill
  // matches the sidebar rows above without growing the space between section rules.
  sidebarRowTrigger: {
    height: 36,
    paddingLeft: theme.spacing[2],
    paddingRight: theme.spacing[2],
  },
  sidebarRowTitle: {
    color: theme.colors.foregroundExtraMuted,
    fontWeight: theme.fontWeight.normal,
  },
  touchTrigger: { paddingLeft: TASK_CARD_TOUCH_ICON_CENTER - 10 },
  metadata: {
    marginLeft: "auto",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flexShrink: 0,
  },
  compactTrigger: { justifyContent: "center", paddingHorizontal: 2, gap: 4 },
  stackedTrigger: {
    flexDirection: "column",
    height: "auto",
    minHeight: 44,
    paddingVertical: 2,
    gap: 2,
  },
  compactMetadata: { marginLeft: 0, minWidth: 0, flexShrink: 1 },
  stackedMetadata: { maxWidth: "100%", justifyContent: "center", flexWrap: "wrap", gap: 2 },
  hoverable: hoverStyle({ backgroundColor: theme.colors.surfaceSidebarHover }),
  status: {
    fontSize: Math.round(theme.fontSize.sm * 0.8),
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
  },
  title: { flexShrink: 1, minWidth: 0 },
  // Fills the room up to the count, so its width tells how much a longer tag could take.
  titleTag: { flexGrow: 1, flexShrink: 0, flexDirection: "row", alignItems: "center" },
  measure: {
    position: "absolute",
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    overflow: "hidden",
    opacity: 0,
  },
  measureRow: {
    position: "absolute",
    left: 0,
    top: 0,
    width: 4000,
    flexDirection: "row",
    alignItems: "flex-start",
  },
  measureItem: { flexShrink: 0 },
  arrow: { width: 16, height: 16, flexShrink: 0 },
  body: { gap: theme.spacing[1] },
  collapsed: { display: "none" },
}));
