import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

interface WindowEndpoints {
  first: string;
  last: string;
  dragging: boolean;
}

function contentCaret(root: HTMLElement, x: number, y: number) {
  const doc = root.ownerDocument;
  const point = doc.caretPositionFromPoint?.(x, y);
  const fallback = point ? null : doc.caretRangeFromPoint?.(x, y);
  const node = point?.offsetNode ?? fallback?.startContainer;
  const offset = point?.offset ?? fallback?.startOffset;
  if (!(node instanceof Text) || offset === undefined || !root.contains(node)) return null;
  if (!node.parentElement?.closest("[data-message-text],[data-detail-text]")) return null;
  if (node.parentElement.closest('[data-paseo-markdown-ignore],[role="button"],button'))
    return null;
  return { node, offset };
}

function sameEndpoints(a: WindowEndpoints | null, b: WindowEndpoints | null) {
  return a?.first === b?.first && a?.last === b?.last && a?.dragging === b?.dragging;
}

// A stationary pointer beyond the scrollport can leave the focus in the
// composer or on a line that has scrolled away. Keep the original anchor
// and move only the focus to text at the new viewport edge.
function extendEdgeDrag(root: HTMLElement, event: PointerEvent) {
  const doc = root.ownerDocument;
  const selection = doc.getSelection();
  if (!selection || selection.isCollapsed || !root.contains(selection.anchorNode)) return;
  const { top, bottom, left, right } = root.getBoundingClientRect();
  const y = event.clientY;
  if (y >= top && y <= bottom) return;
  const x = Math.max(left + 8, Math.min(event.clientX, right - 8));
  // Skip padding, gaps and controls. Older WebKit exposes the range form.
  for (let inset = 2; inset < Math.min(bottom - top, 96); inset += 4) {
    const edge = y < top ? top + inset : bottom - inset;
    const caret = contentCaret(root, x, edge) ?? contentCaret(root, (left + right) / 2, edge);
    if (!caret) continue;
    if (selection.focusNode !== caret.node || selection.focusOffset !== caret.offset) {
      selection.extend(caret.node, caret.offset);
    }
    break;
  }
}

// Selection is owned by the browser. Keep real DOM nodes between its endpoints in
// order, even after the pointer leaves the viewport or history is prepended.
export function useSelectionWindow(container: RefObject<HTMLElement | null>, active: boolean) {
  const range = useRef<WindowEndpoints | null>(null);
  const [endpoints, setEndpoints] = useState<WindowEndpoints | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  const clearSelection = useCallback(() => cancel.current?.(), []);
  useEffect(() => {
    const root = container.current;
    if (!root || !active) {
      range.current = null;
      setEndpoints(null);
      return;
    }
    const doc = root.ownerDocument;
    let pressed: number | null = null;
    let origin: string | undefined;

    const row = (node: Node) => {
      if (!root.contains(node)) return undefined;
      const element = node instanceof Element ? node : node.parentElement;
      return element?.closest<HTMLElement>("[data-history-row-id]")?.dataset.historyRowId;
    };
    const update = () => {
      const selection = doc.getSelection();
      const selected =
        selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
      let next: WindowEndpoints | null = origin
        ? { first: origin, last: origin, dragging: true }
        : null;
      if (selected && selected.intersectsNode(root)) {
        const first = row(selected.startContainer);
        const last = row(selected.endContainer);
        if (first || last) {
          // A focus in adjacent UI must not pin the entire unseen transcript.
          // During drag the range extractor already bridges to the viewport.
          next = {
            first: first ?? origin ?? "",
            last: last ?? origin ?? "",
            dragging: pressed !== null,
          };
        }
      }
      if (sameEndpoints(range.current, next)) return;
      range.current = next;
      setEndpoints(next);
    };
    let pointer: PointerEvent | null = null;
    const move = (event: PointerEvent) => {
      if (event.pointerId !== pressed) return;
      // Some browsers lose pointerup when the mouse leaves the window.
      if ((event.buttons & 1) === 0) release();
      else pointer = event;
    };
    const scroll = () => {
      if (pointer) extendEdgeDrag(root, pointer);
    };
    const detach = () => {
      pointer = null;
      doc.removeEventListener("pointermove", move, true);
      root.removeEventListener("scroll", scroll);
    };
    const release = (event?: PointerEvent) => {
      if (pressed === null || (event && event.pointerId !== pressed)) return;
      if (origin && event?.type === "pointerup" && event.pointerType === "mouse") {
        extendEdgeDrag(root, event);
      }
      detach();
      pressed = null;
      origin = undefined;
      update();
    };
    const down = (event: PointerEvent) => {
      if (!event.isPrimary) return;
      release();
      if (
        event.button !== 0 ||
        event.pointerType !== "mouse" ||
        !(event.target instanceof Element) ||
        event.target.closest('button, input, textarea, [role="button"], [contenteditable="true"]')
      )
        return;
      origin = row(event.target);
      if (!origin) return;
      pressed = event.pointerId;
      doc.addEventListener("pointermove", move, { capture: true, passive: true });
      root.addEventListener("scroll", scroll, { passive: true });
      update();
    };
    cancel.current = () => {
      release();
      const selection = doc.getSelection();
      if (selection && !selection.isCollapsed && root.contains(selection.anchorNode)) {
        selection.removeAllRanges();
      }
      range.current = null;
      setEndpoints(null);
    };
    const blur = () => release();
    doc.addEventListener("pointerdown", down, true);
    doc.addEventListener("pointerup", release, true);
    doc.addEventListener("pointercancel", release, true);
    doc.addEventListener("selectionchange", update);
    doc.defaultView?.addEventListener("blur", blur);
    update();
    return () => {
      detach();
      cancel.current = null;
      doc.removeEventListener("pointerdown", down, true);
      doc.removeEventListener("pointerup", release, true);
      doc.removeEventListener("pointercancel", release, true);
      doc.removeEventListener("selectionchange", update);
      doc.defaultView?.removeEventListener("blur", blur);
    };
  }, [active, container]);

  return { endpoints, range, clearSelection };
}

export function selectedRowIndexes(
  rows: readonly { id: string }[],
  selection: WindowEndpoints | null,
  visible: { startIndex: number; endIndex: number },
): number[] {
  if (!selection || !rows.length) return [];
  const position = (id: string) => {
    const index = rows.findIndex((item) => item.id === id);
    // The permanent tail follows the virtual rows in the same DOM parent.
    return index < 0 ? rows.length : index;
  };
  // A missing endpoint is outside the thread. Only a real tail row can
  // extend the pinned interval all the way through virtual history.
  let start = selection.first
    ? position(selection.first)
    : Math.min(visible.startIndex, position(selection.last));
  let end = selection.last ? position(selection.last) : Math.max(start, visible.endIndex);
  // Autoscroll can move the render window before the next selectionchange.
  if (selection.dragging) {
    start = Math.min(start, visible.startIndex);
    end = Math.max(end, visible.endIndex);
  }
  const pinned: number[] = [];
  for (let index = start; index <= end && index < rows.length; index++) pinned.push(index);
  return pinned;
}
