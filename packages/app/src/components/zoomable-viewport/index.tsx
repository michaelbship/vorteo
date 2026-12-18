import { useCallback, useEffect, useMemo, useState } from "react";
import { View, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import {
  FIT_TRANSFORM,
  fitContentSize,
  isActivePinchUpdate,
  isPointInsideTransformedContent,
  panContent,
  zoomContentAtPoint,
  type ViewportPoint,
  type ViewportSize,
} from "./geometry";
import { ViewportToolbar } from "./toolbar";
import type { ZoomableViewportProps } from "./types";

const DEFAULT_MAX_SCALE = 8;
const DEFAULT_MIN_SCALE = 0.25;

export function ZoomableViewport({
  contentSize,
  children,
  actions = [],
  accessibilityLabel,
  fit,
  maxScale = DEFAULT_MAX_SCALE,
  minScale = DEFAULT_MIN_SCALE,
  onSwipe,
  onPressOutsideContent,
  style,
  testID,
}: ZoomableViewportProps) {
  const [viewport, setViewport] = useState<ViewportSize | null>(null);
  const [toolbarScale, setToolbarScale] = useState(1);
  const transform = useSharedValue(FIT_TRANSFORM);
  const previousFocal = useSharedValue<ViewportPoint | undefined>(undefined);
  const limits = useMemo(() => ({ minScale, maxScale }), [minScale, maxScale]);
  const pinchTouchCount = useSharedValue(0);
  const fittedContent = useMemo(
    () => (viewport ? fitContentSize(contentSize, viewport, fit) : null),
    [contentSize, fit, viewport],
  );

  const reset = useCallback(() => {
    transform.value = FIT_TRANSFORM;
    setToolbarScale(1);
  }, [transform]);

  useEffect(
    () => reset(),
    [contentSize.height, contentSize.width, reset, viewport?.width, viewport?.height],
  );

  const canSwipe = useSharedValue(false);
  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .averageTouches(true)
        .onBegin(() => {
          canSwipe.value = transform.value.scale === 1;
        })
        .onTouchesDown((event) => {
          if (event.numberOfTouches > 1) canSwipe.value = false;
        })
        .onEnd((event, success) => {
          if (
            success &&
            onSwipe &&
            canSwipe.value &&
            transform.value.scale === 1 &&
            Math.abs(event.translationX) > 48 &&
            Math.abs(event.translationX) > 2 * Math.abs(event.translationY)
          ) {
            runOnJS(onSwipe)(event.translationX < 0 ? 1 : -1);
          }
        })
        .onChange((event) => {
          if (!fittedContent || !viewport || event.numberOfPointers !== 1) return;
          // Stay active through a pinch so the remaining finger can keep dragging.
          transform.value = panContent({
            transform: transform.value,
            delta: { x: event.changeX, y: event.changeY },
            fittedContent,
            viewport,
            limits,
          });
        }),
    [canSwipe, onSwipe, fittedContent, limits, transform, viewport],
  );

  const pinchGesture = useMemo(
    () =>
      Gesture.Pinch()
        .onTouchesDown((event) => {
          pinchTouchCount.value = event.numberOfTouches;
          previousFocal.value = undefined;
        })
        .onTouchesUp((event) => {
          pinchTouchCount.value = event.numberOfTouches;
          previousFocal.value = undefined;
        })
        .onStart((event) => {
          pinchTouchCount.value = event.numberOfPointers;
          previousFocal.value = { x: event.focalX, y: event.focalY };
        })
        .onChange((event) => {
          if (!fittedContent || !viewport) return;
          // Ignore Android's last update with the remaining finger as the focal point.
          if (!isActivePinchUpdate(pinchTouchCount.value, event.numberOfPointers)) return;
          const focalPoint = { x: event.focalX, y: event.focalY };
          transform.value = zoomContentAtPoint({
            transform: transform.value,
            scale: transform.value.scale * event.scaleChange,
            previousFocalPoint: previousFocal.value,
            focalPoint,
            fittedContent,
            viewport,
            limits,
          });
          previousFocal.value = focalPoint;
        })
        .onFinalize(() => {
          pinchTouchCount.value = 0;
          runOnJS(setToolbarScale)(transform.value.scale);
        }),
    [fittedContent, limits, pinchTouchCount, previousFocal, transform, viewport],
  );

  const zoom = useCallback(
    (factor: number, focalPoint?: ViewportPoint) => {
      if (!fittedContent || !viewport) return;
      const next = zoomContentAtPoint({
        transform: transform.value,
        scale: transform.value.scale * factor,
        focalPoint: focalPoint ?? { x: viewport.width / 2, y: viewport.height / 2 },
        fittedContent,
        viewport,
        limits,
      });
      transform.value = next;
      setToolbarScale(next.scale);
    },
    [fittedContent, limits, transform, viewport],
  );

  const doubleTapGesture = useMemo(
    () =>
      Gesture.Tap()
        .numberOfTaps(2)
        .onEnd((event, success) => {
          if (!success) return;
          if (transform.value.scale === 1) runOnJS(zoom)(2, { x: event.x, y: event.y });
          else runOnJS(reset)();
        }),
    [reset, transform, zoom],
  );
  const backdropTapGesture = useMemo(
    () =>
      Gesture.Tap()
        .numberOfTaps(1)
        .onEnd((event, success) => {
          if (!success || !fittedContent || !viewport || !onPressOutsideContent) return;
          const isInside = isPointInsideTransformedContent({
            point: { x: event.x, y: event.y },
            transform: transform.value,
            fittedContent,
            viewport,
          });
          if (!isInside) runOnJS(onPressOutsideContent)();
        }),
    [fittedContent, onPressOutsideContent, transform, viewport],
  );
  const tapGesture = useMemo(
    () => Gesture.Exclusive(doubleTapGesture, backdropTapGesture),
    [backdropTapGesture, doubleTapGesture],
  );
  const transformGesture = useMemo(
    () => Gesture.Simultaneous(panGesture, pinchGesture),
    [panGesture, pinchGesture],
  );
  const gesture = useMemo(
    () => Gesture.Exclusive(transformGesture, tapGesture),
    [tapGesture, transformGesture],
  );

  const zoomIn = useCallback(() => zoom(1.25), [zoom]);
  const zoomOut = useCallback(() => zoom(0.8), [zoom]);
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width > 0 && height > 0) setViewport({ width, height });
  }, []);

  const translationStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: transform.value.x }, { translateY: transform.value.y }],
  }));
  const scaleStyle = useAnimatedStyle(() => ({ transform: [{ scale: transform.value.scale }] }));
  const frameStyle = useMemo(
    () => [
      styles.contentFrame,
      { width: fittedContent?.width ?? 0, height: fittedContent?.height ?? 0 },
      translationStyle,
    ],
    [fittedContent, translationStyle],
  );

  return (
    <View onLayout={handleLayout} style={[styles.root, style]} testID={testID}>
      <GestureDetector gesture={gesture}>
        <View
          accessibilityLabel={accessibilityLabel}
          accessibilityRole={accessibilityLabel ? "image" : undefined}
          style={styles.canvas}
          testID={testID ? `${testID}-canvas` : undefined}
        >
          {fittedContent ? (
            <Animated.View style={frameStyle}>
              <Animated.View style={[styles.content, scaleStyle]}>{children}</Animated.View>
            </Animated.View>
          ) : null}
        </View>
      </GestureDetector>
      <ViewportToolbar
        actions={actions}
        maxScale={maxScale}
        minScale={minScale}
        onReset={reset}
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
        scale={toolbarScale}
        visible
      />
    </View>
  );
}

const styles = StyleSheet.create(() => ({
  root: { flex: 1, minHeight: 0, overflow: "hidden", position: "relative" },
  canvas: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  contentFrame: { flexShrink: 0 },
  content: { width: "100%", height: "100%" },
}));
