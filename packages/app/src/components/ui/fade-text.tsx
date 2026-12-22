import { useCallback, useEffect, useRef, type Ref } from "react";
import { Text, type TextProps, type TextStyle } from "react-native";
import { isWeb } from "@/constants/platform";

const DEFAULT_FADE_PX = 16;

function applyOverflowFade(node: HTMLElement, fadePx: number) {
  const overflow = node.scrollWidth - node.clientWidth;
  if (overflow <= 1) {
    node.style.maskImage = "";
    node.style.removeProperty("-webkit-mask-image");
    return;
  }
  const mask = `linear-gradient(to right, black calc(100% - ${fadePx}px), transparent)`;
  node.style.maskImage = mask;
  node.style.setProperty("-webkit-mask-image", mask);
}

const WEB_CLIP_STYLE: TextStyle = isWeb
  ? ({
      overflow: "hidden",
      textOverflow: "clip",
      whiteSpace: "nowrap",
    } as TextStyle)
  : {};

export interface FadeTextProps extends Omit<TextProps, "numberOfLines" | "ellipsizeMode"> {
  /** Soft right-edge fade depth in pixels on web when text overflows. Defaults to 16. */
  fadeSize?: number;
}

/**
 * Single-line text that dissolves softly at its right edge only when overflowing (never `...`).
 */
export function FadeText({ fadeSize = DEFAULT_FADE_PX, style, children, ...rest }: FadeTextProps) {
  const nodeRef = useRef<HTMLElement | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  const attachRef = useCallback(
    (instance: unknown) => {
      cleanupRef.current?.();
      cleanupRef.current = null;
      nodeRef.current = null;
      if (!isWeb || !(instance instanceof HTMLElement)) return;
      nodeRef.current = instance;
      const update = () => applyOverflowFade(instance, fadeSize);
      const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
      resize?.observe(instance);
      const mutation =
        typeof MutationObserver === "undefined" ? null : new MutationObserver(update);
      mutation?.observe(instance, { childList: true, characterData: true, subtree: true });
      update();
      cleanupRef.current = () => {
        resize?.disconnect();
        mutation?.disconnect();
        instance.style.maskImage = "";
        instance.style.removeProperty("-webkit-mask-image");
      };
    },
    [fadeSize],
  );

  useEffect(() => {
    if (isWeb && nodeRef.current) applyOverflowFade(nodeRef.current, fadeSize);
  }, [children, fadeSize]);

  return (
    <Text
      ref={attachRef as Ref<Text>}
      numberOfLines={1}
      ellipsizeMode="clip"
      style={[WEB_CLIP_STYLE, style]}
      {...rest}
    >
      {children}
    </Text>
  );
}
