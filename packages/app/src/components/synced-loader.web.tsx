import { memo, useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { View, type View as NativeView } from "react-native";
import {
  SYNCED_LOADER_COLUMNS,
  SYNCED_LOADER_DOT_COUNT,
  getSyncedLoaderDotOpacity,
} from "@/components/synced-loader-state";
import { useWebAnimationActive } from "@/utils/web-animation-active";

const DOT_KEYS = Array.from({ length: SYNCED_LOADER_DOT_COUNT }, (_, i) => `dot-${i}`);
const REDUCED_MOTION_TIME_MS = 0;
// Six 900 ms slots sampled every 150 ms: compositor-interpolated opacity keyframes
// replace the per-frame JS requestAnimationFrame clock and Reanimated style worklets.
const SYNCED_LOADER_WEB_LOOP_MS = 5_400;
const SYNCED_LOADER_WEB_STEPS = 36;

const RESTING_OPACITIES: readonly number[] = Array.from(
  { length: SYNCED_LOADER_DOT_COUNT },
  (_, dotIndex) => getSyncedLoaderDotOpacity(REDUCED_MOTION_TIME_MS, dotIndex),
);

const DOT_KEYFRAMES: readonly Keyframe[][] = Array.from(
  { length: SYNCED_LOADER_DOT_COUNT },
  (_, dotIndex) => {
    const frames: Keyframe[] = [];
    const firstOpacity = getSyncedLoaderDotOpacity(0, dotIndex);
    for (let step = 0; step < SYNCED_LOADER_WEB_STEPS; step += 1) {
      const timeMs = (step / SYNCED_LOADER_WEB_STEPS) * SYNCED_LOADER_WEB_LOOP_MS;
      frames.push({
        offset: step / SYNCED_LOADER_WEB_STEPS,
        opacity: getSyncedLoaderDotOpacity(timeMs, dotIndex),
      });
    }
    frames.push({ offset: 1, opacity: firstOpacity });
    return frames;
  },
);

export function SyncedLoader({ size = 10, color }: { size?: number; color: string }) {
  const animate = useWebAnimationActive();

  const gap = Math.max(1, Math.round(size * 0.12));
  const dotSize = Math.max(2, (size - gap * 2) / SYNCED_LOADER_COLUMNS);
  const gridSide = dotSize * SYNCED_LOADER_COLUMNS + gap * (SYNCED_LOADER_COLUMNS - 1);

  const gridStyle = useMemo(() => ({ width: gridSide, height: gridSide }), [gridSide]);
  const containerStyle = useMemo(
    () =>
      ({
        width: size,
        height: size,
        alignItems: "center",
        justifyContent: "center",
      }) as const,
    [size],
  );

  return (
    <View style={containerStyle}>
      <View style={gridStyle}>
        {DOT_KEYS.map((key, dotIndex) => {
          const rowIndex = Math.floor(dotIndex / SYNCED_LOADER_COLUMNS);
          const columnIndex = dotIndex % SYNCED_LOADER_COLUMNS;

          return (
            <SpinnerDot
              key={key}
              color={color}
              dotSize={dotSize}
              dotIndex={dotIndex}
              animate={animate}
              left={columnIndex * (dotSize + gap)}
              top={rowIndex * (dotSize + gap)}
            />
          );
        })}
      </View>
    </View>
  );
}

const SpinnerDot = memo(function SpinnerDot({
  color,
  dotSize,
  dotIndex,
  animate,
  left,
  top,
}: {
  color: string;
  dotSize: number;
  dotIndex: number;
  animate: boolean;
  left: number;
  top: number;
}) {
  const elementRef = useRef<HTMLElement | null>(null);
  const setElementRef = useCallback((instance: NativeView | null) => {
    elementRef.current = instance instanceof HTMLElement ? instance : null;
  }, []);

  useLayoutEffect(() => {
    const element = elementRef.current;
    if (!animate || !element || typeof element.animate !== "function") {
      return;
    }
    const animation = element.animate(DOT_KEYFRAMES[dotIndex], {
      duration: SYNCED_LOADER_WEB_LOOP_MS,
      iterations: Number.POSITIVE_INFINITY,
    });
    animation.startTime = 0;
    return () => {
      animation.cancel();
    };
  }, [animate, dotIndex]);

  const dotStyle = useMemo(
    () => ({
      width: dotSize,
      height: dotSize,
      borderRadius: dotSize / 2,
      backgroundColor: color,
      opacity: RESTING_OPACITIES[dotIndex],
      position: "absolute" as const,
      left,
      top,
    }),
    [dotSize, color, dotIndex, left, top],
  );

  return <View ref={setElementRef} style={dotStyle} />;
});
