import { createContext, useCallback, useContext, useMemo, type ReactNode } from "react";
import { Text, View, type StyleProp, type TextStyle } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Wrench } from "lucide-react-native";
import { useIsFloatingHeader } from "@/components/floating-header";
import { SidebarSectionRule } from "@/components/sidebar/sidebar-separator";
import { useFooterLeadingRule } from "@/components/sidebar/footer-rules";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { PressHighlight } from "@/components/ui/press-highlight";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { requestSettingsJump } from "@/screens/settings/settings-jump";
import type { Theme } from "@/styles/theme";
import {
  blockersLine,
  clockTime,
  messageHold,
  operationName,
  phaseLine,
  sinceLine,
  staleLine,
  type MaintenanceProgress,
} from "./maintenance-progress";
import {
  maintenanceAnchorId,
  useClock,
  useMaintenanceProgress,
  type LiveMaintenance,
} from "./maintenance-detail";
import { serverTarget } from "./maintenance-model-source";
import { sendNotice } from "@/composer/submit";

/**
 * Running installation maintenance, shown the same way everywhere (#720): one sidebar row, one
 * phone entry, the Host and Dev rows in Settings > System, Health and the composer. All read
 * `useMaintenanceProgress`, which reads the installation session the app already polls.
 */

const MaintenanceIcon = withUnistyles(Wrench);
const ThemedSpinner = withUnistyles(LoadingSpinner);
const iconColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const spinnerColor = (theme: Theme) => ({ color: theme.colors.foreground });
const phoneIconColor = (theme: Theme) => ({ color: theme.colors.accentText });
const warningIconColor = (theme: Theme) => ({ color: theme.colors.statusWarning });
const SIDEBAR_SPINNER_SIZE = 28;
const PHONE_SPINNER_SIZE = 20;

// ---------------------------------------------------------------------------------------------
// Words. Plain English, shared by every surface, as the rest of Settings > System is written.
// ---------------------------------------------------------------------------------------------

const LOCKED_DETAIL = "Unlock System settings to see what it is doing.";

/** The one-line summary the sidebar row and the phone entry show. */
function summary(
  progress: LiveMaintenance,
  now: number,
): { title: string; detail: string; overdue: boolean } {
  if (progress.locked) {
    return {
      title: progress.locked.running ? "Maintenance is running" : "Maintenance is waiting to start",
      detail: LOCKED_DETAIL,
      overdue: false,
    };
  }
  if (progress.operations.length === 0) {
    const last = progress.finished[progress.finished.length - 1]!;
    return { title: `${last.name} finished`, detail: `at ${clockTime(last.at)}`, overdue: false };
  }
  const [first] = progress.operations;
  const stale = staleLine(progress);
  if (progress.operations.length > 1) {
    // Names first, so a narrow phone line still says what is running; the oldest sets the time.
    const holding = progress.operations.some((operation) => operation.holdsMessages);
    const overdue = progress.operations.some((operation) => operation.overdue);
    const oldest = progress.operations.reduce((left, right) =>
      Date.parse(right.since?.at ?? "") < Date.parse(left.since?.at ?? "") ? right : left,
    );
    const details = [
      overdue ? "past deadline" : null,
      holding ? "messages held" : null,
      sinceLine(oldest, now),
      stale,
    ];
    return {
      title: progress.operations.map(operationName).join(", "),
      detail: details.filter(Boolean).join(" · "),
      overdue,
    };
  }
  const overdue = first!.overdue;
  const details = [
    overdue ? "past deadline" : null,
    sinceLine(first!, now),
    first!.holdsMessages ? "messages held" : null,
    stale,
  ];
  return {
    title: `${operationName(first!)}: ${phaseLine(first!)}`,
    detail: details.filter(Boolean).join(" · "),
    overdue,
  };
}

function hasMaintenance(progress: LiveMaintenance | null): progress is LiveMaintenance {
  return Boolean(
    progress && (progress.locked || progress.operations.length > 0 || progress.finished.length > 0),
  );
}

function isMaintenanceActive(progress: LiveMaintenance | null): boolean {
  return Boolean(progress && (progress.locked || progress.operations.length > 0));
}

const SYSTEM_ROUTE = "/settings/health";

/** Opens Settings > System at the operation, or at the page top when locked or several run. */
function useOpenMaintenance(
  progress: Pick<MaintenanceProgress, "operations"> | null,
  onBeforeNavigate?: () => void,
) {
  const router = useRouter();
  const target =
    progress && progress.operations.length === 1 ? progress.operations[0]!.target : null;
  return useCallback(() => {
    onBeforeNavigate?.();
    const jump = {
      pane: "system.health",
      ...(target ? { anchorId: maintenanceAnchorId(target) } : {}),
      focus: true,
    };
    if (!requestSettingsJump(jump)) router.push(SYSTEM_ROUTE);
  }, [onBeforeNavigate, router, target]);
}

// ---------------------------------------------------------------------------------------------
// Sidebar row
// ---------------------------------------------------------------------------------------------

/**
 * One muted row at the bottom of the sidebar while maintenance runs, in the footer's status row
 * style. It is progress, not an owner decision, so it carries no attention badge.
 */
export function MaintenanceSidebarRow({
  rail = false,
  onBeforeNavigate,
}: {
  rail?: boolean;
  onBeforeNavigate?: () => void;
}) {
  const progress = useMaintenanceProgress();
  const shown = hasMaintenance(progress);
  const active = isMaintenanceActive(progress);
  const rule = useFooterLeadingRule("maintenance", shown);
  const now = useClock(shown);
  const open = useOpenMaintenance(progress, onBeforeNavigate);
  if (!shown) return null;
  const { title, detail, overdue } = summary(progress, now);
  return (
    <>
      {rule ? <SidebarSectionRule testID="sidebar-maintenance-rule" /> : null}
      <Tooltip>
        <TooltipTrigger asChild>
          <PressHighlight
            style={rail ? styles.rail : styles.row}
            highlightStyle={styles.pressed}
            accessibilityRole="button"
            accessibilityLabel={`${title}. ${detail}`}
            accessibilityHint="Opens System settings at this operation"
            onPress={open}
            testID="sidebar-maintenance-status"
          >
            <MaintenanceIcon size={16} uniProps={overdue ? warningIconColor : iconColor} />
            {rail ? null : (
              <>
                <View style={styles.copy}>
                  <Text style={styles.title} numberOfLines={1}>
                    {title}
                  </Text>
                  <Text style={styles.description} numberOfLines={2}>
                    {detail}
                  </Text>
                </View>
                {active ? (
                  <View
                    style={styles.spinner}
                    aria-hidden
                    importantForAccessibility="no-hide-descendants"
                    testID="sidebar-maintenance-spinner"
                  >
                    <ThemedSpinner
                      size={SIDEBAR_SPINNER_SIZE}
                      prominent
                      uniProps={overdue ? warningIconColor : spinnerColor}
                    />
                  </View>
                ) : null}
              </>
            )}
          </PressHighlight>
        </TooltipTrigger>
        <TooltipContent side="right">
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.description}>{detail}</Text>
        </TooltipContent>
      </Tooltip>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Phone entry
// ---------------------------------------------------------------------------------------------

const MaintenancePhoneEntryContext = createContext(false);

/**
 * Enables the compact maintenance status bar rendered directly beneath each screen's mobile
 * toolbar. Kept as a context wrapper at the app root so enabling or hiding it never remounts
 * the page beneath while the owner is typing.
 */
export function MaintenancePhoneEntry({
  enabled,
  children,
}: {
  /** Compact layouts with the app chrome show the bar; elsewhere it stays hidden. */
  enabled: boolean;
  children: ReactNode;
}) {
  return (
    <MaintenancePhoneEntryContext.Provider value={enabled}>
      {children}
    </MaintenancePhoneEntryContext.Provider>
  );
}

/**
 * On phones the sidebar is closed, so while maintenance runs a themed status strip sits directly
 * below the top mobile toolbar.
 */
export function MaintenancePhoneBar({ topBorder }: { topBorder?: boolean } = {}) {
  const enabled = useContext(MaintenancePhoneEntryContext);
  const progress = useMaintenanceProgress();
  const shown = enabled && hasMaintenance(progress);
  const active = isMaintenanceActive(progress);
  const insets = useSafeAreaInsets();
  const floating = useIsFloatingHeader();
  const showTopBorder = topBorder ?? floating;
  const now = useClock(shown);
  const open = useOpenMaintenance(progress);
  const line = shown ? summary(progress, now) : null;
  const lineStyle = useMemo(
    () => [
      styles.phoneLine,
      {
        paddingLeft: insets.left + 12,
        paddingRight: insets.right + 12,
      },
    ],
    [insets.left, insets.right],
  );
  if (!line) return null;
  return (
    <View style={[styles.phoneBarBackdrop, showTopBorder && styles.phoneBarFloating]}>
      <PressHighlight
        style={[styles.phoneBarTint, line.overdue && styles.phoneBarWarningTint]}
        highlightStyle={styles.phonePressed}
        accessibilityRole="button"
        accessibilityLabel={`${line.title}. ${line.detail}`}
        accessibilityHint="Opens System settings at this operation"
        onPress={open}
        testID="phone-maintenance-status"
      >
        <View style={lineStyle}>
          <MaintenanceIcon size={14} uniProps={line.overdue ? warningIconColor : phoneIconColor} />
          <Text style={styles.phoneTitle} numberOfLines={1}>
            {line.title}
          </Text>
          <Text style={styles.phoneDetail} numberOfLines={1}>
            {line.detail}
          </Text>
          {active ? (
            <View
              style={styles.phoneSpinner}
              aria-hidden
              importantForAccessibility="no-hide-descendants"
              testID="phone-maintenance-spinner"
            >
              <ThemedSpinner
                size={PHONE_SPINNER_SIZE}
                prominent
                uniProps={line.overdue ? warningIconColor : phoneIconColor}
              />
            </View>
          ) : null}
        </View>
      </PressHighlight>
    </View>
  );
}

// ---------------------------------------------------------------------------------------------
// Settings > System detail
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// Composer
// ---------------------------------------------------------------------------------------------

/**
 * The composer's send error. Only the daemon's restart-hold refusal, while a tracked hold is
 * active for this thread's daemon, reads as held: the daemon did not keep the message, the draft
 * stays in the input, and the line names what the hold waits for and links to its progress.
 * Every other failure, including one during a hold, shows its own message unchanged.
 */
export function ComposerSendError({
  serverId,
  message,
  style,
}: {
  serverId: string;
  message: string;
  style: StyleProp<TextStyle>;
}) {
  const progress = useMaintenanceProgress();
  const target = serverTarget(serverId);
  const tracked = progress && target ? messageHold(progress, target) : null;
  const hold =
    sendNotice({ result: "failed", error: message, holdActive: tracked !== null }) === "held"
      ? tracked
      : null;
  const open = useOpenMaintenance(hold ? { operations: [hold] } : null);
  if (!hold) {
    return (
      <Text accessibilityRole="alert" style={style}>
        {message}
      </Text>
    );
  }
  const blockers = blockersLine(hold);
  return (
    <Text accessibilityRole="alert" style={styles.held} testID="composer-maintenance-hold">
      {`Not sent: the ${operationName(hold)} is holding new messages until it finishes. Your draft is kept; send it again afterwards. `}
      {blockers ? `${blockers}. ` : null}
      <Text accessibilityRole="link" style={styles.heldLink} onPress={open}>
        See progress
      </Text>
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  rail: {
    width: 44,
    height: 44,
    alignSelf: "center",
    alignItems: "center",
    justifyContent: "center",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minHeight: 48,
  },
  copy: { flex: 1, minWidth: 0 },
  spinner: { flexShrink: 0, alignItems: "center", justifyContent: "center" },
  title: { fontSize: theme.fontSize.sm, lineHeight: 16, color: theme.colors.foreground },
  description: { fontSize: theme.fontSize.sm, lineHeight: 16, color: theme.colors.foregroundMuted },
  pressed: { backgroundColor: theme.colors.surface2 },
  // Matches the mobile toolbar's opaque workspace backdrop, layered with the active theme's
  // accent tint (or warning tint when overdue) and the toolbar's hairline divider.
  phoneBarBackdrop: {
    backgroundColor: theme.colors.surfaceWorkspace,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.divider,
  },
  phoneBarFloating: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.divider,
  },
  phoneBarTint: {
    backgroundColor: theme.colors.accentSubtle,
  },
  phoneBarWarningTint: {
    backgroundColor: theme.colors.statusWarningTint,
  },
  phonePressed: {
    backgroundColor: theme.colors.accentSubtleHovered,
  },
  phoneLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    minHeight: 36,
  },
  phoneTitle: {
    flexShrink: 1,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  phoneDetail: {
    flexShrink: 2,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
  },
  phoneSpinner: {
    marginLeft: "auto",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  detail: { gap: theme.spacing[2], paddingTop: theme.spacing[1] },
  detailOperation: { gap: 2 },
  detailTitle: { fontSize: theme.fontSize.sm, color: theme.colors.foreground },
  // Held is neither a failure (red) nor queued (muted): the warning colour, as Settings uses for it.
  held: { fontSize: theme.fontSize.sm, color: theme.colors.statusWarning },
  heldLink: { color: theme.colors.accent, textDecorationLine: "underline" },
}));
