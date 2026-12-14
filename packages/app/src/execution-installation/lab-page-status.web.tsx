import { createPortal } from "react-dom";
import { useEffect, useRef } from "react";
import { Shield, Zap } from "lucide-react-native";

const MARKER_POSITION_STORAGE_KEY = "vorteo.live-dev-marker.position";
const DRAG_THRESHOLD_PX = 6;
const MARKER_EDGE_MARGIN = 8;

type HorizontalAnchor = "left" | "right";
type VerticalAnchor = "top" | "bottom";

interface CornerMarkerPosition {
  anchorX: HorizontalAnchor;
  offsetX: number;
  anchorY: VerticalAnchor;
  offsetY: number;
}

interface LegacyMarkerPosition {
  x: number;
  y: number;
}

function readMarkerDimensions(marker: HTMLDetailsElement): { width: number; height: number } {
  const summary = marker.querySelector("summary");
  const rect = (summary ?? marker).getBoundingClientRect();
  return {
    width: rect.width || 36,
    height: rect.height || 36,
  };
}

function clampCornerPosition(
  position: CornerMarkerPosition,
  markerWidth: number,
  markerHeight: number,
  viewportWidth: number,
  viewportHeight: number,
): CornerMarkerPosition {
  const maxOffsetX = Math.max(MARKER_EDGE_MARGIN, viewportWidth - markerWidth - MARKER_EDGE_MARGIN);
  const maxOffsetY = Math.max(
    MARKER_EDGE_MARGIN,
    viewportHeight - markerHeight - MARKER_EDGE_MARGIN,
  );
  return {
    anchorX: position.anchorX,
    offsetX: Math.min(Math.max(position.offsetX, MARKER_EDGE_MARGIN), maxOffsetX),
    anchorY: position.anchorY,
    offsetY: Math.min(Math.max(position.offsetY, MARKER_EDGE_MARGIN), maxOffsetY),
  };
}

function markerPositionFromCoords(
  left: number,
  top: number,
  markerWidth: number,
  markerHeight: number,
  viewportWidth: number,
  viewportHeight: number,
): CornerMarkerPosition {
  const maxLeft = Math.max(MARKER_EDGE_MARGIN, viewportWidth - markerWidth - MARKER_EDGE_MARGIN);
  const maxTop = Math.max(MARKER_EDGE_MARGIN, viewportHeight - markerHeight - MARKER_EDGE_MARGIN);
  const clampedLeft = Math.min(Math.max(left, MARKER_EDGE_MARGIN), maxLeft);
  const clampedTop = Math.min(Math.max(top, MARKER_EDGE_MARGIN), maxTop);
  const anchorX: HorizontalAnchor =
    clampedLeft + markerWidth / 2 >= viewportWidth / 2 ? "right" : "left";
  const anchorY: VerticalAnchor =
    clampedTop + markerHeight / 2 >= viewportHeight / 2 ? "bottom" : "top";
  const offsetX = anchorX === "left" ? clampedLeft : viewportWidth - (clampedLeft + markerWidth);
  const offsetY = anchorY === "top" ? clampedTop : viewportHeight - (clampedTop + markerHeight);
  return clampCornerPosition(
    { anchorX, offsetX, anchorY, offsetY },
    markerWidth,
    markerHeight,
    viewportWidth,
    viewportHeight,
  );
}

function isHorizontalAnchor(value: unknown): value is HorizontalAnchor {
  return value === "left" || value === "right";
}

function isVerticalAnchor(value: unknown): value is VerticalAnchor {
  return value === "top" || value === "bottom";
}

function parseStoredMarkerPosition(
  parsed: Partial<CornerMarkerPosition & LegacyMarkerPosition>,
  markerWidth: number,
  markerHeight: number,
): CornerMarkerPosition | null {
  if (
    isHorizontalAnchor(parsed.anchorX) &&
    isVerticalAnchor(parsed.anchorY) &&
    typeof parsed.offsetX === "number" &&
    typeof parsed.offsetY === "number" &&
    Number.isFinite(parsed.offsetX) &&
    Number.isFinite(parsed.offsetY)
  ) {
    return {
      anchorX: parsed.anchorX,
      offsetX: parsed.offsetX,
      anchorY: parsed.anchorY,
      offsetY: parsed.offsetY,
    };
  }
  if (
    typeof parsed.x === "number" &&
    typeof parsed.y === "number" &&
    Number.isFinite(parsed.x) &&
    Number.isFinite(parsed.y)
  ) {
    return markerPositionFromCoords(
      parsed.x,
      parsed.y,
      markerWidth,
      markerHeight,
      window.innerWidth,
      window.innerHeight,
    );
  }
  return null;
}

function readStoredMarkerPosition(
  markerWidth: number,
  markerHeight: number,
): CornerMarkerPosition | null {
  try {
    const raw = window.localStorage.getItem(MARKER_POSITION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CornerMarkerPosition & LegacyMarkerPosition>;
    return parseStoredMarkerPosition(parsed, markerWidth, markerHeight);
  } catch {
    return null;
  }
}

function writeStoredMarkerPosition(position: CornerMarkerPosition): void {
  try {
    window.localStorage.setItem(MARKER_POSITION_STORAGE_KEY, JSON.stringify(position));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

function applyMarkerPosition(
  marker: HTMLDetailsElement,
  position: CornerMarkerPosition,
): CornerMarkerPosition {
  const { width, height } = readMarkerDimensions(marker);
  const clamped = clampCornerPosition(
    position,
    width,
    height,
    window.innerWidth,
    window.innerHeight,
  );
  marker.style.left = clamped.anchorX === "left" ? `${clamped.offsetX}px` : "auto";
  marker.style.right = clamped.anchorX === "right" ? `${clamped.offsetX}px` : "auto";
  marker.style.top = clamped.anchorY === "top" ? `${clamped.offsetY}px` : "auto";
  marker.style.bottom = clamped.anchorY === "bottom" ? `${clamped.offsetY}px` : "auto";

  const left =
    clamped.anchorX === "left" ? clamped.offsetX : window.innerWidth - clamped.offsetX - width;
  const top =
    clamped.anchorY === "top" ? clamped.offsetY : window.innerHeight - clamped.offsetY - height;
  const panel = marker.querySelector<HTMLElement>(".vldm-panel, [data-live-dev-panel]");
  if (panel) {
    const openRight = left + width / 2 < window.innerWidth / 2;
    const openBelow = top < 220;
    panel.style.left = openRight ? "0px" : "auto";
    panel.style.right = openRight ? "auto" : "0px";
    panel.style.top = openBelow ? `${height + 10}px` : "auto";
    panel.style.bottom = openBelow ? "auto" : `${height + 10}px`;
  }
  return clamped;
}

/**
 * Makes a Live dev floating marker draggable via mouse or touch while preserving tap-to-open.
 * Anchors the saved position to the nearest viewport corner across reloads and resizes.
 */
export function attachDraggableMarker(marker: HTMLDetailsElement): () => void {
  const summary = marker.querySelector("summary");
  if (!summary) return () => {};

  summary.style.touchAction = "none";
  summary.style.userSelect = "none";
  summary.style.cursor = "grab";

  const initialDimensions = readMarkerDimensions(marker);
  let currentPosition = readStoredMarkerPosition(initialDimensions.width, initialDimensions.height);
  if (currentPosition) {
    applyMarkerPosition(marker, currentPosition);
  }

  let drag: {
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null = null;
  let suppressClick = false;

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    const rect = marker.getBoundingClientRect();
    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: rect.left,
      originY: rect.top,
      moved: false,
    };
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      drag.moved = true;
      suppressClick = true;
      if (marker.open) marker.open = false;
      summary.style.cursor = "grabbing";
      try {
        summary.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic events in tests may not have an active browser pointer capture.
      }
    }
    event.preventDefault();
    const { width, height } = readMarkerDimensions(marker);
    const nextPosition = markerPositionFromCoords(
      drag.originX + dx,
      drag.originY + dy,
      width,
      height,
      window.innerWidth,
      window.innerHeight,
    );
    currentPosition = applyMarkerPosition(marker, nextPosition);
  };

  const finishDrag = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const wasMoved = drag.moved;
    drag = null;
    summary.style.cursor = "grab";
    if (wasMoved && currentPosition) {
      writeStoredMarkerPosition(currentPosition);
    }
  };

  const onClick = (event: MouseEvent) => {
    if (!suppressClick) return;
    suppressClick = false;
    event.preventDefault();
    event.stopPropagation();
  };

  const onResize = () => {
    if (!currentPosition) return;
    applyMarkerPosition(marker, currentPosition);
  };

  summary.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", finishDrag);
  window.addEventListener("pointercancel", finishDrag);
  summary.addEventListener("click", onClick);
  window.addEventListener("resize", onResize);

  return () => {
    summary.removeEventListener("pointerdown", onPointerDown);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", finishDrag);
    window.removeEventListener("pointercancel", finishDrag);
    summary.removeEventListener("click", onClick);
    window.removeEventListener("resize", onResize);
  };
}

const styles = {
  marker: {
    position: "fixed",
    right: 12,
    bottom: 12,
    zIndex: 2147483647,
    color: "var(--vorteo-floating-foreground,#f2ece8)",
    font: "13px/1.45 system-ui",
  },
  trigger: {
    listStyle: "none",
    cursor: "pointer",
    display: "grid",
    placeItems: "center",
    width: 44,
    height: 44,
    borderRadius: "50%",
    background: "var(--vorteo-floating-background,#161110)",
    border: "1px solid var(--vorteo-floating-border,#3b2a20)",
  },
  panel: {
    position: "absolute",
    right: 0,
    bottom: 52,
    width: "min(280px, 80vw)",
    padding: 14,
    borderRadius: 12,
    background: "var(--vorteo-floating-background,#161110)",
    border: "1px solid var(--vorteo-floating-border,#3b2a20)",
  },
  link: { color: "var(--vorteo-floating-accent,#c96a3e)" },
} as const;

function documentSource() {
  if (typeof document === "undefined") return undefined;
  const marker = document.getElementById("vorteo-live-dev-marker");
  if (marker) return marker.dataset.state === "live" ? "live" : "static";
  for (const script of Array.from(document.scripts)) {
    if (!script.src) continue;
    const url = new URL(script.src);
    if (url.origin !== window.location.origin) continue;
    if (url.pathname.endsWith(".bundle") && url.searchParams.get("dev") === "true") return "live";
    if (url.pathname.startsWith("/_expo/static/js/")) return "static";
  }
  return undefined;
}

export function labPageDescription() {
  switch (documentSource()) {
    case "live":
      return "This tab loaded the live checkout. Interface edits appear here through Fast Refresh.";
    case "static":
      return "This tab loaded the published interface. Live edits appear in the live interface.";
    default:
      return "This tab’s interface source could not be verified.";
  }
}

function isLocalRecovery() {
  return ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
}

// A document opened before owner unlock has no coordinator-injected control.
// Keep the coordinator's control when present, including its startup and recovery details.
export function LabPageStatus({ ready }: { ready: boolean }) {
  useEffect(() => {
    const marker = document.getElementById("vorteo-live-dev-marker")?.dataset.state;
    if (!ready || marker === "safe" || documentSource() === "live" || isLocalRecovery()) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    // Unlocking or restoring an owner session can leave the already-loaded document static.
    // Ask the normal route what it would serve before replacing the current document.
    async function check() {
      try {
        if (document.visibilityState === "visible") {
          const response = await fetch(location.href, {
            headers: { Accept: "text/html" },
            cache: "no-store",
            redirect: "error",
            signal: controller.signal,
          });
          if (response.ok && response.headers.get("content-type")?.includes("text/html")) {
            const html = await response.text();
            if (controller.signal.aborted) return;
            if (html.includes('<details id="vorteo-live-dev-marker" data-state="live">')) {
              location.reload();
              return;
            }
            if (html.includes('<details id="vorteo-live-dev-marker" data-state="safe">')) return;
          }
        }
      } catch {
        // A temporarily disconnected tab retries when the coordinator is reachable again.
      }
      if (!controller.signal.aborted) timer = setTimeout(check, 15000);
    }
    void check();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [ready]);
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const dismiss = (event: PointerEvent | KeyboardEvent) => {
      const panel = ref.current;
      if (!panel?.open) return;
      if (
        event instanceof KeyboardEvent
          ? event.key === "Escape"
          : !panel.contains(event.target as Node)
      ) {
        panel.open = false;
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", dismiss);
    };
  }, []);
  useEffect(() => {
    if (typeof document === "undefined") return;
    const marker =
      (document.getElementById("vorteo-live-dev-marker") as HTMLDetailsElement | null) ??
      ref.current;
    if (!marker) return;
    return attachDraggableMarker(marker);
  }, []);
  if (typeof document === "undefined" || document.getElementById("vorteo-live-dev-marker"))
    return null;
  const source = documentSource();
  const title = {
    live: "Live dev",
    static: "Published interface",
    unknown: "Lab interface status",
  }[source ?? "unknown"];
  const Icon = source === "live" ? Zap : Shield;
  const local = isLocalRecovery();
  return createPortal(
    <details ref={ref} style={styles.marker}>
      <summary aria-label={title + ". Show details."} title={title} style={styles.trigger}>
        <Icon
          size={18}
          color={source === "live" ? "var(--vorteo-status-success,#8fbf8a)" : "currentColor"}
        />
      </summary>
      <div data-live-dev-panel="" style={styles.panel}>
        <strong>{title}</strong>
        <p>{labPageDescription()}</p>
        {local ? (
          <p>
            The local recovery address serves the published interface. Open the installation’s HTTPS
            address for live development.
          </p>
        ) : (
          <a style={styles.link} href={source === "live" ? "/?interface=safe" : "/?interface=live"}>
            {source === "live" ? "Use the static interface" : "Open live interface"}
          </a>
        )}
      </div>
    </details>,
    document.body,
  );
}
