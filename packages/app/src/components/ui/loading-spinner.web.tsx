import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { View, type ActivityIndicatorProps, type View as NativeView } from "react-native";
import { VorteoLogo } from "@/components/icons/paseo-logo";
import { RadarRing } from "./radar-ring";
import { PROMINENT_SPINNER_PERIOD_MS, SPINNER_PERIOD_MS } from "@/styles/spinner";
import { LOADING_INDICATOR } from "@/styles/theme";
import { useWebAnimationActive } from "@/utils/web-animation-active";

interface LoadingSpinnerProps {
  color: string;
  size?: ActivityIndicatorProps["size"];
  style?: ActivityIndicatorProps["style"];
  /** What is loading, such as "Loading sign-in status". Defaults to "Loading". */
  accessibilityLabel?: string;
  /**
   * For a wait the user is watching, such as a submit button or dictation that is transcribing:
   * upstream Paseo's faster turn and a heavier ring. Leave it off for passive status.
   */
  prominent?: boolean;
}

// Upstream's ActivityIndicator ring is 4/32 of its diameter.
const PROMINENT_STROKE_RATIO = 0.125;

const SPINNER_KEYFRAMES: PropertyIndexedKeyframes = {
  transform: ["rotate(0deg)", "rotate(360deg)"],
};

const brandMarkStyle = {
  position: "absolute" as const,
  width: LOADING_INDICATOR.large * 0.9,
  height: LOADING_INDICATOR.large * 0.9,
};

/**
 * Web loading spinner driven by the browser's compositor (Web Animations API)
 * instead of per-frame JS Reanimated updates. Automatically stops when its
 * retained panel is hidden, the document is backgrounded, or reduced motion is on.
 */
export function LoadingSpinner({
  color,
  size = "small",
  style,
  accessibilityLabel = "Loading",
  prominent = false,
}: LoadingSpinnerProps) {
  const baseDiameter = typeof size === "number" ? size : LOADING_INDICATOR[size];
  const diameter = size === "large" ? baseDiameter * 1.25 : baseDiameter;
  const passiveStroke =
    diameter >= 32
      ? LOADING_INDICATOR.largeStroke
      : Math.min(LOADING_INDICATOR.smallStroke, diameter / 10);
  const stroke = prominent ? diameter * PROMINENT_STROKE_RATIO : passiveStroke;
  const period = prominent ? PROMINENT_SPINNER_PERIOD_MS : SPINNER_PERIOD_MS;
  const animate = useWebAnimationActive();

  const carrierRef = useRef<HTMLElement | null>(null);
  const setCarrierRef = useCallback((instance: NativeView | null) => {
    carrierRef.current = instance instanceof HTMLElement ? instance : null;
  }, []);

  useLayoutEffect(() => {
    const element = carrierRef.current;
    if (!animate || !element || typeof element.animate !== "function") {
      return;
    }
    const animation = element.animate(SPINNER_KEYFRAMES, {
      duration: period,
      easing: "linear",
      iterations: Number.POSITIVE_INFINITY,
    });
    animation.startTime = 0;
    return () => {
      animation.cancel();
    };
  }, [animate, period]);

  const containerStyle = useMemo(
    () => [{ alignItems: "center", justifyContent: "center" } as const, style],
    [style],
  );
  const carrierStyle = useMemo(() => ({ width: diameter, height: diameter }), [diameter]);

  return (
    <View role="progressbar" accessibilityLabel={accessibilityLabel} style={containerStyle}>
      {size === "large" ? (
        <View testID="loading-brand-mark" style={brandMarkStyle}>
          <VorteoLogo size={LOADING_INDICATOR.large * 0.9} />
        </View>
      ) : null}
      <View ref={setCarrierRef} style={carrierStyle}>
        <RadarRing size={diameter} strokeWidth={stroke} color={color} />
      </View>
    </View>
  );
}
