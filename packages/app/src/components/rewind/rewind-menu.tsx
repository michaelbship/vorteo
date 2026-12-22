import type { RewindChoice } from "./rewind-mode";
import { RewindConfirmation } from "./confirmation";
import { RewindTimeline } from "./timeline";
import { memo, useContext, useCallback, useMemo, useRef, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { FileText, Layers, MessageSquare, Undo2 } from "lucide-react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { isWeb } from "@/constants/platform";
import { hoverStyle } from "@/styles/hover";
import { type RewindMode, useRewindCapabilities } from "./use-rewind-capabilities";
import type { AgentCapabilityFlags } from "@getpaseo/protocol/agent-types";

export type { RewindMode };

interface RewindMenuProps {
  capabilities: AgentCapabilityFlags;
  messageId?: string;
  rewoundText: string;
  onRewind: (input: { mode: RewindMode; rewoundText: string }) => Promise<void> | void;
  isPending?: boolean;
  testID?: string;
}

function getIcon(mode: RewindMode, color: string): ReactElement {
  switch (mode) {
    case "conversation":
      return <MessageSquare size={16} color={color} />;
    case "files":
      return <FileText size={16} color={color} />;
    case "both":
      return <Layers size={16} color={color} />;
  }
}

export const RewindMenu = memo(function RewindMenu({
  capabilities,
  messageId,
  rewoundText,
  onRewind,
  isPending: isPendingProp = false,
  testID = "rewind-menu",
}: RewindMenuProps) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const rewindLabels = useMemo(
    () => ({
      conversation: t("rewind.actions.conversation"),
      files: t("rewind.actions.files"),
      both: t("rewind.actions.both"),
    }),
    [t],
  );
  const items = useRewindCapabilities(capabilities, rewindLabels);
  const triggerRef = useRef<View>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [pendingMode, setPendingMode] = useState<RewindMode | null>(null);
  const timeline = useContext(RewindTimeline);
  const [choice, setChoice] = useState<RewindChoice | null>(null);
  const isLocked = isPendingProp || pendingMode !== null || Boolean(timeline?.busy);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next && pendingMode !== null) return;
      setIsOpen(next);
    },
    [pendingMode],
  );

  const run = useCallback(
    async (mode: RewindMode) => {
      if (isLocked) return;
      setPendingMode(mode);
      try {
        await onRewind({ mode, rewoundText });
      } catch {
        // useRewindAgentMutation owns the toast; the menu only owns flow state.
      } finally {
        setPendingMode(null);
        setIsOpen(false);
      }
    },
    [isLocked, onRewind, rewoundText],
  );

  const select = useCallback(
    (mode: RewindMode) => () => {
      if (isLocked) return;
      // COMPAT(rewindProgress): added 2026-12-19, remove after 2027-06-19 once all supported daemons advertise it.
      if (timeline) {
        setIsOpen(false);
        const confirmation = timeline.confirmation(mode, messageId);
        if (confirmation) {
          setChoice(confirmation);
          return;
        }
      }
      void run(mode);
    },
    [isLocked, timeline, messageId, run],
  );
  const cancel = useCallback(() => setChoice(null), []);
  const confirm = useCallback(() => {
    setChoice(null);
    if (choice) void run(choice.mode);
  }, [choice, run]);

  // On web the icon strokes with the trigger's CSS color, which brightens on browser :hover.
  const restIconColor = isWeb ? "currentColor" : theme.colors.foregroundMuted;
  const triggerStyle = useCallback(
    () => [styles.trigger, isLocked ? styles.triggerDisabled : null],
    [isLocked],
  );

  const tooltipContent = useMemo(
    () => (
      <TooltipContent side="top" align="center" offset={8}>
        <Text style={styles.tooltipText}>{t("rewind.tooltip")}</Text>
      </TooltipContent>
    ),
    [t],
  );

  if (items.length === 0) {
    return null;
  }

  return (
    <>
      <DropdownMenu open={isOpen} onOpenChange={handleOpenChange}>
        <Tooltip delayDuration={250} enabledOnDesktop enabledOnMobile={false}>
          <TooltipTrigger asChild>
            <View style={styles.triggerSlot} collapsable={false}>
              <DropdownMenuTrigger
                ref={triggerRef}
                accessibilityLabel={t("rewind.tooltip")}
                accessibilityRole="button"
                disabled={isLocked}
                style={triggerStyle}
                testID={`${testID}-trigger`}
              >
                {({ open }) => (
                  <Undo2 size={16} color={open ? theme.colors.foreground : restIconColor} />
                )}
              </DropdownMenuTrigger>
            </View>
          </TooltipTrigger>
          {tooltipContent}
        </Tooltip>
        <DropdownMenuContent align="end" minWidth={220} side="bottom" testID={`${testID}-content`}>
          <View style={styles.warningHeader}>
            <Text style={styles.warningText}>{t("rewind.warning")}</Text>
          </View>
          <DropdownMenuSeparator />
          {items.map((item) => (
            <DropdownMenuItem
              key={item.mode}
              closeOnSelect={false}
              disabled={isLocked && pendingMode !== item.mode}
              leading={getIcon(item.mode, theme.colors.foreground)}
              onSelect={select(item.mode)}
              status={pendingMode === item.mode ? "pending" : undefined}
              testID={item.testID}
            >
              {item.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {choice && !timeline?.busy ? (
        <RewindConfirmation
          triggerRef={triggerRef}
          choice={choice}
          cancel={cancel}
          confirm={confirm}
        />
      ) : null}
    </>
  );
});

const styles = StyleSheet.create((theme) => ({
  trigger: {
    padding: theme.spacing[1],
    paddingTop: theme.spacing[1],
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "transparent",
    ...hoverStyle({ color: theme.colors.foreground }, { color: theme.colors.foregroundMuted }),
  },
  triggerDisabled: {
    opacity: theme.opacity[50],
  },
  triggerSlot: {
    alignSelf: "center",
  },
  tooltipText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  warningHeader: {
    paddingHorizontal: theme.spacing[3],
    paddingTop: theme.spacing[2],
    paddingBottom: theme.spacing[2],
  },
  warningText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
