import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { View, type StyleProp, type View as NativeView, type ViewStyle } from "react-native";
import { SKELETON_PULSE_COUNT, SKELETON_PULSE_MS } from "@/components/ui/skeleton-pulse";
import { statusMarkEasing } from "@/utils/status-mark-motion.web";
import { useWebAnimationActive } from "@/utils/web-animation-active";

/** When the pulse began on the document timeline, so shapes of one skeleton pulse together. */
export type SkeletonPulseClock = number;

const PULSE_KEYFRAMES: PropertyIndexedKeyframes = { opacity: [0.4, 0.8, 0.4] };
const PULSE_TIMING: KeyframeAnimationOptions = {
  duration: SKELETON_PULSE_MS,
  easing: statusMarkEasing(SKELETON_PULSE_MS),
  iterations: SKELETON_PULSE_COUNT,
};

export function useSkeletonPulse(): SkeletonPulseClock {
  const [startedAt] = useState(() => Number(document.timeline?.currentTime ?? 0));
  return startedAt;
}

/**
 * A placeholder shape; `style` sets its size, radius and color. The browser runs the pulse on its
 * compositor: `Animated` has no native driver here and would restyle every shape on every frame.
 */
export function SkeletonPulse({
  pulse,
  style,
}: {
  pulse: SkeletonPulseClock;
  style: StyleProp<ViewStyle>;
}) {
  const active = useWebAnimationActive();
  const shape = useRef<HTMLElement | null>(null);
  const setShape = useCallback((instance: NativeView | null) => {
    shape.current = instance instanceof HTMLElement ? instance : null;
  }, []);
  useLayoutEffect(() => {
    if (!active || typeof shape.current?.animate !== "function") return;
    const animation = shape.current.animate(PULSE_KEYFRAMES, PULSE_TIMING);
    animation.startTime = pulse;
    return () => animation.cancel();
  }, [active, pulse]);
  return <View ref={setShape} style={[style, RESTING]} />;
}

const RESTING = { opacity: 0.4 };
