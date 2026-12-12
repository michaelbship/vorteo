import React, { memo, useEffect, useState } from "react";
import { Text, View, type StyleProp, type TextStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { isWeb } from "@/constants/platform";
import {
  createInitialTypewriterState,
  stepTypewriterState,
  syncTypewriterTarget,
  TYPEWRITER_DELETE_STEP_MS,
  TYPEWRITER_TYPE_STEP_MS,
  type RunningCommandActivity,
} from "./running-command-summary";

function prefersReducedMotion(): boolean {
  if (!isWeb || typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Typewriter-style live summary of the most recently run command, occupying the space to the right
 * of the running turn's elapsed time counter. Rapidly deletes the previous summary when a new
 * command runs, then types the new command in cleanly.
 */
export const RunningCommandTicker = memo(function RunningCommandTicker({
  activity,
  active,
  textStyle,
}: {
  activity: RunningCommandActivity | null;
  active: boolean;
  textStyle?: StyleProp<TextStyle>;
}) {
  const reducedMotion = prefersReducedMotion();
  const [state, setState] = useState(() => createInitialTypewriterState(activity, reducedMotion));

  useEffect(() => {
    setState((current) => syncTypewriterTarget(current, activity, reducedMotion));
  }, [activity, reducedMotion]);

  useEffect(() => {
    if (!active || state.phase === "idle") return;
    const delay = state.phase === "deleting" ? TYPEWRITER_DELETE_STEP_MS : TYPEWRITER_TYPE_STEP_MS;
    const timer = setTimeout(() => {
      setState(stepTypewriterState);
    }, delay);
    return () => clearTimeout(timer);
  }, [active, state.phase, state.displayed, state.targetId, state.targetText]);

  if (!state.displayed && state.phase === "idle") {
    return null;
  }

  const isAnimating = state.phase !== "idle";

  return (
    <View
      style={styles.container}
      testID="turn-working-command-ticker"
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Text
        style={[state.displayedKind === "thought" ? styles.thoughtText : styles.text, textStyle]}
        numberOfLines={1}
        ellipsizeMode="tail"
      >
        {state.displayed}
      </Text>
      {isAnimating ? <View style={styles.cursor} /> : null}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    overflow: "hidden",
    pointerEvents: "none",
    ...(isWeb
      ? ({
          maskImage: "linear-gradient(to right, black calc(100% - 20px), transparent)",
          WebkitMaskImage: "linear-gradient(to right, black calc(100% - 20px), transparent)",
        } as Record<string, unknown>)
      : {}),
  },
  text: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foregroundExtraMuted,
    fontSize: 13,
    fontFamily: theme.fontFamily.mono,
  },
  thoughtText: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foregroundExtraMuted,
    fontSize: 13,
  },
  cursor: {
    width: 1.5,
    height: 12,
    marginLeft: 2,
    borderRadius: 1,
    backgroundColor: theme.colors.accent,
    flexShrink: 0,
  },
}));
