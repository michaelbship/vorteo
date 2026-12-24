import { useEffect, useMemo, useRef } from "react";
import { Animated, type StyleProp, type ViewStyle } from "react-native";
import { SKELETON_PULSE_COUNT, SKELETON_PULSE_MS } from "@/components/ui/skeleton-pulse";

export type SkeletonPulseClock = Animated.Value;

/** One looping value per skeleton, shared by its shapes so they pulse together. */
export function useSkeletonPulse(): SkeletonPulseClock {
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: SKELETON_PULSE_MS / 2,
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: SKELETON_PULSE_MS / 2,
          useNativeDriver: true,
        }),
      ]),
      { iterations: SKELETON_PULSE_COUNT },
    );
    animation.start();
    return () => animation.stop();
  }, [pulse]);
  return pulse;
}

/** A placeholder shape; `style` sets its size, radius and color. */
export function SkeletonPulse({
  pulse,
  style,
}: {
  pulse: SkeletonPulseClock;
  style: StyleProp<ViewStyle>;
}) {
  const opacity = pulse.interpolate({
    inputRange: [0, 1],
    outputRange: [0.4, 0.8],
  });
  const pulseStyle = useMemo(() => [style, { opacity }], [style, opacity]);
  return <Animated.View style={pulseStyle} />;
}
