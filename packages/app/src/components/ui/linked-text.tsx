import { useCallback, useMemo } from "react";
import {
  Text,
  type GestureResponderEvent,
  type StyleProp,
  type TextProps,
  type TextStyle,
} from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { getIsElectron, isWeb } from "@/constants/platform";
import type { ForgeShorthand } from "@/git/forge-shorthand";
import { hoverStyle } from "@/styles/hover";
import { openExternalUrl } from "@/utils/open-external-url";
import { splitLinkedText } from "./linked-text-segments";

export interface LinkedTextProps extends Omit<TextProps, "children"> {
  children?: string | null;
  linkStyle?: StyleProp<TextStyle>;
  shorthand?: ForgeShorthand | null;
}

interface InlineLinkProps {
  href: string;
  label: string;
  linkStyle?: StyleProp<TextStyle>;
}

function InlineLink({ href, label, linkStyle }: InlineLinkProps) {
  const handlePress = useCallback(
    (event: GestureResponderEvent) => {
      const native = event.nativeEvent as
        | { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean }
        | undefined;
      if (
        isWeb &&
        !getIsElectron() &&
        (native?.metaKey || native?.ctrlKey || native?.shiftKey || native?.altKey)
      ) {
        event.stopPropagation();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      void openExternalUrl(href);
    },
    [href],
  );

  const webProps = isWeb
    ? ({ href, hrefAttrs: { target: "_blank", rel: "noopener noreferrer" } } as Record<
        string,
        unknown
      >)
    : undefined;

  return (
    <Text
      {...webProps}
      accessibilityRole="link"
      onPress={handlePress}
      style={[styles.link, linkStyle]}
    >
      {label}
    </Text>
  );
}

/**
 * Renders user-facing prose with embedded HTTP(S) URLs and Markdown links turned into inline
 * clickable links that open safely through `openExternalUrl`.
 */
export function LinkedText({ children, linkStyle, shorthand, ...props }: LinkedTextProps) {
  const segments = useMemo(
    () => (children ? splitLinkedText(children, shorthand ? { shorthand } : undefined) : []),
    [children, shorthand],
  );
  const hasLinks = segments.some((segment) => segment.kind === "link");

  if (!hasLinks) {
    return <Text {...props}>{children}</Text>;
  }

  return (
    <Text {...props}>
      {segments.map((segment) =>
        segment.kind === "link" ? (
          <InlineLink
            key={`${segment.start}:${segment.href}`}
            href={segment.href}
            label={segment.label}
            linkStyle={linkStyle}
          />
        ) : (
          segment.text
        ),
      )}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  link: {
    color: theme.colors.accentText,
    ...hoverStyle(
      { textDecorationLine: "underline" },
      { cursor: "pointer" as unknown as undefined },
    ),
  },
}));
