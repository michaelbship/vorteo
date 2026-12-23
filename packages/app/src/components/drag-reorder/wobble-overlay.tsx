import { useEffect, type ReactNode } from "react";
import { View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";

const WOBBLE_DEGREES = 1.05;

export function LiftedDragCard({ active, children }: { active: boolean; children: ReactNode }) {
  const reducedMotion = useReducedMotion();
  const rotation = useSharedValue(0);

  useEffect(() => {
    if (!active || reducedMotion) {
      rotation.value = 0;
      return;
    }
    rotation.value = -WOBBLE_DEGREES;
    rotation.value = withRepeat(
      withTiming(WOBBLE_DEGREES, { duration: 600, easing: Easing.inOut(Easing.ease) }),
      -1,
      true,
    );
    return () => cancelAnimation(rotation);
  }, [active, reducedMotion, rotation]);

  const wobble = useAnimatedStyle(() => ({
    transform: [{ scale: active ? 1.02 : 1 }, { rotate: `${rotation.value}deg` }],
  }));

  return (
    <Animated.View style={[active && styles.card, wobble]}>
      {children}
      {active ? <View pointerEvents="none" style={styles.outline} /> : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface1,
    ...theme.shadow.lg,
  },
  outline: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
  },
}));
