import { useEffect, useMemo, useRef, useState } from "react";
import { Image, View, type StyleProp, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { ViewportFitOptions, ViewportSize } from "./geometry";
import { ZoomableViewport } from "./index";
import type { ZoomableViewportAction } from "./types";

interface ZoomableImageProps {
  uri: string;
  accessibilityLabel?: string;
  actions?: ZoomableViewportAction[];
  contentSize?: ViewportSize;
  fit?: ViewportFitOptions;
  maxScale?: number;
  minScale?: number;
  onDimensions?: (size: ViewportSize) => void;
  onError?: () => void;
  onSwipe?: (step: number) => void;
  onPressOutsideContent?: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  wheelActivation?: "always" | "modifier";
}

export function ZoomableImage({
  uri,
  accessibilityLabel,
  actions,
  contentSize,
  fit,
  maxScale,
  minScale = 1,
  onDimensions,
  onError,
  onSwipe,
  onPressOutsideContent,
  style,
  testID = "zoomable-image",
  wheelActivation = "always",
}: ZoomableImageProps) {
  const [loadedSize, setLoadedSize] = useState<ViewportSize | null>(null);
  const onDimensionsRef = useRef(onDimensions);
  useEffect(() => {
    onDimensionsRef.current = onDimensions;
  }, [onDimensions]);
  const contentWidth = contentSize?.width;
  const contentHeight = contentSize?.height;
  const resolvedSize = useMemo(
    () =>
      contentWidth !== undefined && contentHeight !== undefined
        ? { width: contentWidth, height: contentHeight }
        : loadedSize,
    [contentHeight, contentWidth, loadedSize],
  );
  const source = useMemo(() => ({ uri }), [uri]);

  useEffect(() => {
    if (contentWidth !== undefined && contentHeight !== undefined) {
      onDimensionsRef.current?.({ width: contentWidth, height: contentHeight });
      return;
    }
    let active = true;
    setLoadedSize(null);
    Image.getSize(
      uri,
      (width, height) => {
        if (active && width > 0 && height > 0) {
          const size = { width, height };
          setLoadedSize(size);
          onDimensionsRef.current?.(size);
        }
      },
      () => {
        if (active) onError?.();
      },
    );
    return () => {
      active = false;
    };
  }, [contentHeight, contentWidth, onError, uri]);

  if (!resolvedSize) {
    return (
      <View style={[styles.root, style]} testID={testID}>
        <Image
          accessibilityIgnoresInvertColors
          accessibilityLabel={accessibilityLabel}
          accessibilityRole="image"
          onError={onError}
          resizeMode="contain"
          source={source}
          style={styles.image}
          testID={`${testID}-image`}
        />
      </View>
    );
  }

  return (
    <ZoomableViewport
      accessibilityLabel={accessibilityLabel}
      actions={actions}
      contentSize={resolvedSize}
      fit={fit}
      maxScale={maxScale}
      minScale={minScale}
      onSwipe={onSwipe}
      onPressOutsideContent={onPressOutsideContent}
      style={style}
      testID={testID}
      wheelActivation={wheelActivation}
    >
      <Image
        accessibilityIgnoresInvertColors
        onError={onError}
        resizeMode="contain"
        source={source}
        style={styles.image}
        testID={`${testID}-image`}
      />
    </ZoomableViewport>
  );
}

const styles = StyleSheet.create(() => ({
  root: { flex: 1, minHeight: 0 },
  image: { pointerEvents: "none", width: "100%", height: "100%" },
}));
