import type { ReactElement } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useInsideWorkspaceHoverCard } from "@/components/workspace-hover-card-scope";
import { StyleSheet } from "react-native-unistyles";
import { StatusMark } from "@/components/status-mark";
import { SidebarRowToneContext } from "@/components/sidebar/row-tone";
import { MARK_HINT_DELAY_MS, type MarkExplanation } from "@/components/ui/mark-hint";
import { Tooltip, TooltipContent, TooltipText, TooltipTrigger } from "@/components/ui/tooltip";
import {
  agentStateWord,
  statusKeyEntries,
  type SidebarStatusKeyState,
} from "@/utils/sidebar-agent-state";
/** Each state's own mark, the one every surface draws, at the key's size. */
function KeyMark({ state }: { state: SidebarStatusKeyState }) {
  const mark = <StatusMark state={state} surface="popover" />;
  return state === "running" ? <View style={styles.ring}>{mark}</View> : mark;
}

/**
 * The key to the sidebar's status marks, shown under a status mark's own explanation: every
 * state a row can be in, with the one being pointed at picked out. It puts the legend where the
 * question arises, so no mark has to be learned from memory.
 */
export function StatusKey({ current }: { current: SidebarStatusKeyState }) {
  const { t } = useTranslation();
  // The key opens from sidebar rows, whose tone reaches a tooltip through its portal but whose
  // CSS colour does not; reset it so each mark draws as itself rather than in the row's tone.
  return (
    <SidebarRowToneContext.Provider value={null}>
      <View style={styles.key} testID="sidebar-status-key">
        {statusKeyEntries(current).map((entry) => (
          <View
            key={entry.state}
            style={styles.entry}
            testID={`sidebar-status-key-${entry.state}`}
            aria-current={entry.current ? "true" : undefined}
          >
            <View style={[styles.mark, !entry.current && styles.otherMark]}>
              <KeyMark state={entry.state} />
            </View>
            <Text style={[styles.label, entry.current && styles.currentLabel]} numberOfLines={1}>
              {agentStateWord(entry.state, t)}
            </Text>
          </View>
        ))}
      </View>
    </SidebarRowToneContext.Provider>
  );
}

/**
 * Explains a status mark on hover: the status's name, one line about it, then the key. With
 * `asChild` the child must be a host view and becomes the hover target.
 */
export function StatusHint({
  state,
  label,
  description,
  asChild = false,
  children,
}: MarkExplanation & {
  state: SidebarStatusKeyState;
  asChild?: boolean;
  children: ReactElement;
}) {
  // A workspace row's hover card already explains its status mark; no second bubble.
  const insideHoverCard = useInsideWorkspaceHoverCard();
  if (insideHoverCard) return asChild ? children : <View>{children}</View>;
  return (
    <Tooltip delayDuration={MARK_HINT_DELAY_MS}>
      <TooltipTrigger asChild passive>
        {asChild ? children : <View>{children}</View>}
      </TooltipTrigger>
      <TooltipContent>
        <TooltipText label={label} description={description} />
        <StatusKey current={state} />
      </TooltipContent>
    </Tooltip>
  );
}

const styles = StyleSheet.create((theme) => ({
  key: {
    flexDirection: "row",
    flexWrap: "wrap",
    rowGap: theme.spacing[1],
    marginTop: theme.spacing[2],
    paddingTop: theme.spacing[2],
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
    minWidth: 232,
  },
  entry: {
    width: "50%",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  mark: { width: 14, height: 14, alignItems: "center", justifyContent: "center" },
  otherMark: { opacity: 0.75 },
  ring: { transform: [{ scale: 0.8 }] },
  label: {
    flexShrink: 1,
    color: theme.colors.foregroundExtraMuted,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
  },
  currentLabel: { color: theme.colors.foreground, fontWeight: theme.fontWeight.semibold },
}));
