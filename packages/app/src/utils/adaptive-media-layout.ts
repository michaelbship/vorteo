export type AdaptiveMediaChromePlacement = "side" | "bottom";

export type PreviewZoomKind = "image" | "web" | "deck" | "pdf" | "url";

export interface MediaDimensions {
  width: number;
  height: number;
}

export interface AdaptiveMediaChromeLayoutInput {
  /** Whether the app is in compact (mobile/narrow) form factor. */
  compact: boolean;
  /** Measured width inside the modal body in CSS pixels. */
  containerWidth: number;
  /** Measured height inside the modal body in CSS pixels. */
  containerHeight: number;
  /** Natural width of the active media item when known (> 0). */
  mediaWidth?: number | null;
  /** Natural height of the active media item when known (> 0). */
  mediaHeight?: number | null;
  /** Width reserved by the right-hand inspector rail when chrome is placed on the side. */
  sidePanelWidth?: number;
  /** Height reserved by the bottom dock when chrome is placed at the bottom. */
  bottomBarHeight?: number;
  /** Minimum media stage width required before placing chrome on the side. */
  minStageWidth?: number;
  /** Previous placement used to preserve state across hidden-surface 0x0 frames or apply dead-band hysteresis. */
  previousPlacement?: AdaptiveMediaChromePlacement | null;
}

export interface AdaptiveMediaChromeLayoutResult {
  placement: AdaptiveMediaChromePlacement;
  /** Rendered contain-fitted area (px^2) when chrome sits on the side. */
  sideArea: number;
  /** Rendered contain-fitted area (px^2) when chrome sits at the bottom. */
  bottomArea: number;
}

export interface PreviewZoomLayoutInput {
  compact: boolean;
  kind: PreviewZoomKind;
  comparing: boolean;
  containerWidth: number;
  containerHeight: number;
  mediaWidth?: number | null;
  mediaHeight?: number | null;
  sidePanelWidth?: number;
  bottomBarHeight?: number;
  minStageWidth?: number;
  previousInspectorPlacement?: AdaptiveMediaChromePlacement | null;
}

export interface PreviewZoomLayoutResult {
  /** Where the Details inspector docks when open ("side" right rail or "bottom" dock). */
  inspectorPlacement: AdaptiveMediaChromePlacement;
  /** Direction for two side-by-side comparison stages. */
  compareDirection: "row" | "column";
}

export const DEFAULT_SIDE_PANEL_WIDTH = 320;
export const DEFAULT_BOTTOM_BAR_HEIGHT = 128;
export const DEFAULT_PREVIEW_BOTTOM_BAR_HEIGHT = 220;
export const DEFAULT_MIN_STAGE_WIDTH = 420;
export const DEFAULT_COMPARE_ROW_MIN_WIDTH = 680;
export const DEFAULT_COMPARE_MIN_STAGE_WIDTH = DEFAULT_COMPARE_ROW_MIN_WIDTH;
export const DEFAULT_CONTAINER_FALLBACK_RATIO = 1.45;
export const CHROME_HYSTERESIS_FACTOR = 1.04;
const COMPARE_STAGE_GAP = 8;

function isPositiveFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function readDimensionsFromRecord(
  record: unknown,
  widthKey: string,
  heightKey: string,
): MediaDimensions | null {
  if (typeof record !== "object" || record === null) return null;
  const width = Reflect.get(record, widthKey);
  const height = Reflect.get(record, heightKey);
  if (isPositiveFinite(width) && isPositiveFinite(height)) {
    return { width, height };
  }
  return null;
}

/**
 * Extract natural image dimensions from a React Native or react-native-web Image `onLoad` event.
 * Native provides `nativeEvent.source.{width, height}`; react-native-web forwards the DOM
 * load event whose `nativeEvent.target` is an `HTMLImageElement` with `{naturalWidth, naturalHeight}`.
 */
export function extractImageLoadDimensions(event: unknown): MediaDimensions | null {
  if (typeof event !== "object" || event === null) return null;
  const nativeEvent = Reflect.get(event, "nativeEvent");
  if (typeof nativeEvent !== "object" || nativeEvent === null) return null;
  const fromSource = readDimensionsFromRecord(
    Reflect.get(nativeEvent, "source"),
    "width",
    "height",
  );
  if (fromSource) return fromSource;
  const fromTarget = readDimensionsFromRecord(
    Reflect.get(nativeEvent, "target"),
    "naturalWidth",
    "naturalHeight",
  );
  if (fromTarget) return fromTarget;
  return readDimensionsFromRecord(
    Reflect.get(nativeEvent, "currentTarget"),
    "naturalWidth",
    "naturalHeight",
  );
}

/**
 * Exact pixel area (`width * height`) occupied by content of `aspectRatio` (`width / height`)
 * when fitted with `contain` inside a stage of `stageWidth x stageHeight`.
 */
export function computeContainFittedArea(
  stageWidth: number,
  stageHeight: number,
  aspectRatio: number,
): number {
  if (
    !isPositiveFinite(stageWidth) ||
    !isPositiveFinite(stageHeight) ||
    !isPositiveFinite(aspectRatio)
  ) {
    return 0;
  }
  const stageRatio = stageWidth / stageHeight;
  if (aspectRatio >= stageRatio) {
    const renderedHeight = stageWidth / aspectRatio;
    return stageWidth * renderedHeight;
  }
  const renderedWidth = stageHeight * aspectRatio;
  return renderedWidth * stageHeight;
}

function choosePlacementByArea(
  sideArea: number,
  bottomArea: number,
  previousPlacement: AdaptiveMediaChromePlacement | null | undefined,
): AdaptiveMediaChromePlacement {
  if (previousPlacement === "side") {
    return bottomArea > sideArea * CHROME_HYSTERESIS_FACTOR ? "bottom" : "side";
  }
  return sideArea > bottomArea * CHROME_HYSTERESIS_FACTOR ? "side" : "bottom";
}

/**
 * Choose whether modal controls should sit in a right-hand inspector rail ("side") or a
 * horizontal bottom dock ("bottom") to maximize the viewable contain-fitted media area.
 */
export function resolveAdaptiveMediaChromeLayout(
  input: AdaptiveMediaChromeLayoutInput,
): AdaptiveMediaChromeLayoutResult {
  const sidePanelWidth = input.sidePanelWidth ?? DEFAULT_SIDE_PANEL_WIDTH;
  const bottomBarHeight = input.bottomBarHeight ?? DEFAULT_BOTTOM_BAR_HEIGHT;
  const minStageWidth = input.minStageWidth ?? DEFAULT_MIN_STAGE_WIDTH;

  if (input.compact) {
    return { placement: "bottom", sideArea: 0, bottomArea: 0 };
  }

  const hasContainerSize =
    isPositiveFinite(input.containerWidth) && isPositiveFinite(input.containerHeight);
  if (!hasContainerSize) {
    return {
      placement: input.previousPlacement ?? "bottom",
      sideArea: 0,
      bottomArea: 0,
    };
  }

  const mediaRatio =
    isPositiveFinite(input.mediaWidth) && isPositiveFinite(input.mediaHeight)
      ? input.mediaWidth / input.mediaHeight
      : null;
  const bottomStageHeight = Math.max(0, input.containerHeight - bottomBarHeight);

  if (input.containerWidth < sidePanelWidth + minStageWidth) {
    const bottomArea =
      mediaRatio === null
        ? 0
        : computeContainFittedArea(input.containerWidth, bottomStageHeight, mediaRatio);
    return { placement: "bottom", sideArea: 0, bottomArea };
  }

  if (mediaRatio !== null) {
    const sideStageWidth = Math.max(0, input.containerWidth - sidePanelWidth);
    const sideArea = computeContainFittedArea(sideStageWidth, input.containerHeight, mediaRatio);
    const bottomArea = computeContainFittedArea(
      input.containerWidth,
      bottomStageHeight,
      mediaRatio,
    );
    return {
      placement: choosePlacementByArea(sideArea, bottomArea, input.previousPlacement),
      sideArea,
      bottomArea,
    };
  }

  const containerRatio = input.containerWidth / input.containerHeight;
  const threshold =
    input.previousPlacement === "side"
      ? DEFAULT_CONTAINER_FALLBACK_RATIO / CHROME_HYSTERESIS_FACTOR
      : DEFAULT_CONTAINER_FALLBACK_RATIO;
  return {
    placement: containerRatio >= threshold ? "side" : "bottom",
    sideArea: 0,
    bottomArea: 0,
  };
}

function resolveComparingImageInspectorPlacement(
  input: PreviewZoomLayoutInput,
  sidePanelWidth: number,
  bottomBarHeight: number,
): AdaptiveMediaChromePlacement {
  if (!isPositiveFinite(input.containerWidth) || !isPositiveFinite(input.containerHeight)) {
    return input.previousInspectorPlacement ?? "bottom";
  }
  if (input.containerWidth < sidePanelWidth + DEFAULT_COMPARE_MIN_STAGE_WIDTH) {
    return "bottom";
  }
  if (!isPositiveFinite(input.mediaWidth) || !isPositiveFinite(input.mediaHeight)) {
    return "bottom";
  }
  const ratio = input.mediaWidth / input.mediaHeight;
  const paneSideWidth = Math.max(
    0,
    (input.containerWidth - sidePanelWidth - COMPARE_STAGE_GAP) / 2,
  );
  const paneBottomWidth = Math.max(0, (input.containerWidth - COMPARE_STAGE_GAP) / 2);
  const bottomStageHeight = Math.max(0, input.containerHeight - bottomBarHeight);
  const sideArea = computeContainFittedArea(paneSideWidth, input.containerHeight, ratio);
  const bottomArea = computeContainFittedArea(paneBottomWidth, bottomStageHeight, ratio);
  return choosePlacementByArea(sideArea, bottomArea, input.previousInspectorPlacement);
}

/**
 * Resolve desktop/compact layout for PreviewZoom across interactive snapshots (web, deck, pdf,
 * url) and images, accounting for side-by-side version comparison and measured image aspect ratio.
 */
export function resolvePreviewZoomLayout(input: PreviewZoomLayoutInput): PreviewZoomLayoutResult {
  if (input.compact) {
    return {
      inspectorPlacement: "bottom",
      compareDirection: "column",
    };
  }

  const sidePanelWidth = input.sidePanelWidth ?? DEFAULT_SIDE_PANEL_WIDTH;
  const bottomBarHeight = input.bottomBarHeight ?? DEFAULT_PREVIEW_BOTTOM_BAR_HEIGHT;
  const minStageWidth = input.minStageWidth ?? DEFAULT_MIN_STAGE_WIDTH;

  const hasContainerSize =
    isPositiveFinite(input.containerWidth) && isPositiveFinite(input.containerHeight);
  const compareDirection: "row" | "column" =
    input.comparing && hasContainerSize && input.containerWidth < DEFAULT_COMPARE_ROW_MIN_WIDTH
      ? "column"
      : "row";

  if (input.kind === "image") {
    const inspectorPlacement =
      input.comparing && compareDirection === "row"
        ? resolveComparingImageInspectorPlacement(input, sidePanelWidth, bottomBarHeight)
        : resolveAdaptiveMediaChromeLayout({
            compact: false,
            containerWidth: input.containerWidth,
            containerHeight: input.containerHeight,
            mediaWidth: input.mediaWidth,
            mediaHeight: input.mediaHeight,
            sidePanelWidth,
            bottomBarHeight,
            minStageWidth,
            previousPlacement: input.previousInspectorPlacement,
          }).placement;
    return { inspectorPlacement, compareDirection };
  }

  if (!hasContainerSize) {
    return {
      inspectorPlacement: input.previousInspectorPlacement ?? "side",
      compareDirection,
    };
  }

  const requiredWidth = input.comparing
    ? sidePanelWidth + DEFAULT_COMPARE_MIN_STAGE_WIDTH
    : sidePanelWidth + minStageWidth;
  return {
    inspectorPlacement: input.containerWidth >= requiredWidth ? "side" : "bottom",
    compareDirection,
  };
}
