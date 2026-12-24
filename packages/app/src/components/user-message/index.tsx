import { useState, useCallback, useMemo, type ReactNode } from "react";
import { View, type LayoutChangeEvent, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { AgentMessage } from "@getpaseo/protocol/agent-message";
import { PreviewHeight } from "@/assistant-selection-copy/selection-body";
import { Button } from "@/components/ui/button";
import { EdgeFade } from "@/components/ui/edge-fade";
import { useProviderIcon } from "@/components/provider-icons";
import { useSessionStore } from "@/stores/session-store";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { isNative, isWeb } from "@/constants/platform";

const PREVIEW_HEIGHT = 240;
const PREVIEW_DATASET = { clippedPreview: "true" };
// Native View still clips with "scroll", but Yoga measures its children without
// the height cap. "hidden" caps the measured body too, hiding the expand control.
const previewStyle: ViewStyle = {
  maxHeight: PREVIEW_HEIGHT,
  overflow: isNative ? "scroll" : "hidden",
};

const FADE_HEIGHT = 48;
const FADE_MASK = `linear-gradient(to bottom, black calc(100% - ${FADE_HEIGHT}px), transparent)`;
// A real fade on the web: the clipped text goes transparent toward its cut edge, so the bubble's
// own colour shows through in every theme, with nothing painted over the text.
const FADED_PREVIEW = isWeb
  ? ({ maskImage: FADE_MASK, WebkitMaskImage: FADE_MASK } as ViewStyle)
  : undefined;

export function MessagePreview({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const measure = useCallback(
    (event: LayoutChangeEvent) => setOverflowing(event.nativeEvent.layout.height > PREVIEW_HEIGHT),
    [],
  );
  const toggle = useCallback(() => setExpanded((value) => !value), []);
  const accessibilityState = useMemo(() => ({ expanded }), [expanded]);
  return (
    <>
      <View
        style={!expanded && [previewStyle, overflowing && FADED_PREVIEW]}
        dataSet={overflowing && !expanded ? PREVIEW_DATASET : undefined}
      >
        <View style={styles.body} onLayout={measure}>
          <PreviewHeight value={overflowing && !expanded ? PREVIEW_HEIGHT : null}>
            {children}
          </PreviewHeight>
        </View>
        {/* The web fades the text itself (see `fadedPreview`). Native paints the bubble's own
            colour over it instead. */}
        {overflowing && !expanded && !isWeb ? (
          <EdgeFade edge="bottom" solidFraction={0} backdrop="userMessage" style={styles.fade} />
        ) : null}
      </View>
      {overflowing ? (
        <Button
          variant="ghost"
          size="sm"
          style={[styles.toggle, expanded && styles.expandedToggle]}
          accessibilityState={accessibilityState}
          onPress={toggle}
        >
          {t(expanded ? "turnSummary.showLess" : "turnSummary.showMore")}
        </Button>
      ) : null}
    </>
  );
}

export function MessageSender({
  sender,
  serverId,
}: {
  sender: AgentMessage["sender"];
  serverId?: string;
}) {
  const { t } = useTranslation();
  const host = sender.serverId ?? serverId;
  const agent = useSessionStore((state) => {
    const session = host ? state.sessions[host] : undefined;
    return session?.agents.get(sender.id) ?? session?.agentDetails.get(sender.id);
  });
  const ProviderIcon = useProviderIcon(agent?.provider ?? "", host);
  const renderProviderIcon = useCallback(
    (color: string) => <ProviderIcon size={16} color={color} />,
    [ProviderIcon],
  );
  const openSender = useCallback(() => {
    if (host) navigateToAgent({ serverId: host, agentId: sender.id });
  }, [host, sender.id]);
  return (
    <Button
      variant="ghost"
      size="sm"
      leftIcon={renderProviderIcon}
      style={styles.sender}
      textStyle={styles.senderText}
      numberOfLines={1}
      disabled={!host}
      onPress={openSender}
    >
      {t("turnSummary.sentBy", { name: agent?.title ?? sender.title ?? sender.id })}
    </Button>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { flexShrink: 0 },
  sender: { paddingRight: 0, borderRightWidth: 0, maxWidth: "100%" },
  senderText: { flexShrink: 1 },
  toggle: { alignSelf: "flex-start", paddingHorizontal: 0, minHeight: 0, borderWidth: 0 },
  expandedToggle: { marginTop: theme.spacing[2] },
  fade: { position: "absolute", bottom: 0, left: 0, right: 0, height: FADE_HEIGHT },
}));
