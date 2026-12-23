import { findClusterBreak } from "@marijn/find-cluster-break";

export interface Line {
  start: number;
  top: number;
  height: number;
  naturalBottom?: number;
  clipLeft?: number;
  clipRight?: number;
  /** Insertion positions in UTF-16 order, including the trailing edge. */
  xs: number[];
}

export interface Body {
  key: string;
  text: string;
  lines: Line[];
  previewHeight?: number;
}

export function visibleBody(
  key: string,
  view: Pick<Body, "text" | "lines"> & { y: number },
  clip: number | null,
  previous?: Body,
): Body | null {
  if (clip === null) return { key, lines: view.lines, text: view.text };
  const lines = view.lines.filter(
    (line) => (line.naturalBottom ?? line.top + line.height) <= view.y + clip,
  );
  const last = lines.at(-1);
  if (!last) return null;
  const end = last.start + last.xs.length - 1;
  // When the bottom of the prompt scrolls out of the viewport, the last
  // measured line moves up. Keep only a prefix we already saw in this preview.
  const retain =
    lines.length === view.lines.length &&
    previous?.previewHeight === clip &&
    previous.text.length > end &&
    view.text.startsWith(previous.text);
  return {
    key,
    lines,
    previewHeight: clip,
    text: retain ? previous.text : view.text.slice(0, end),
  };
}

export interface Point {
  x: number;
  y: number;
}
export interface Cursor {
  key: string;
  offset: number;
}
export interface NativeRange {
  start: Cursor;
  end: Cursor;
}

function visibleX(line: Line, offset: number) {
  const x = line.xs[offset - line.start];
  return x !== undefined && x >= (line.clipLeft ?? -Infinity) && x <= (line.clipRight ?? Infinity)
    ? x
    : undefined;
}

function nextOffset(text: string, offset: number) {
  return offset >= text.length ? offset + 1 : findClusterBreak(text, offset);
}

// VoiceOver and TalkBack adjust a handle by one rendered insertion position.
export function adjustRange(
  rows: Body[],
  range: NativeRange,
  handle: keyof NativeRange,
  step: 1 | -1,
): NativeRange {
  const cursor = range[handle];
  const fixed = handle === "start" ? range.end : range.start;
  const index = rows.findIndex((row) => row.key === cursor.key);
  for (let i = index; i >= 0 && i < rows.length; i += step) {
    const body = rows[i]!;
    let nearest = step === 1 ? Infinity : -Infinity;
    for (const line of body.lines) {
      for (
        let pos = line.start;
        pos < line.start + line.xs.length;
        pos = nextOffset(body.text, pos)
      ) {
        if (i === index && (pos - cursor.offset) * step <= 0) continue;
        if (visibleX(line, pos) === undefined) continue;
        if ((nearest - pos) * step > 0) nearest = pos;
      }
    }
    if (!Number.isFinite(nearest)) continue;
    if (body.key === fixed.key && nearest === fixed.offset) return range;
    return orderedRange(
      rows.map((row) => row.key),
      fixed,
      { key: body.key, offset: nearest },
    );
  }
  return range;
}

export function nearestCursor(bodies: Body[], point: Point): Cursor | null {
  let best = Infinity;
  let cursor: Cursor | null = null;
  for (const body of bodies) {
    for (const line of body.lines) {
      const dy = Math.abs(line.top + line.height / 2 - point.y);
      if (dy * 8 >= best) continue;
      for (
        let offset = line.start;
        offset < line.start + line.xs.length;
        offset = nextOffset(body.text, offset)
      ) {
        const x = visibleX(line, offset);
        if (x === undefined) continue;
        const distance = 8 * dy + Math.abs(x - point.x);
        if (distance < best) {
          best = distance;
          cursor = { key: body.key, offset };
        }
      }
    }
  }
  return cursor;
}

export function wordAt(cursor: Cursor, text: string): NativeRange | null {
  // Hermes versions without Intl.Segmenter still support Unicode properties.
  for (const match of text.matchAll(/[\p{L}\p{N}\p{M}_]+|[^\s]/gu)) {
    const start = match.index;
    const end = Math.max(start + match[0].length, findClusterBreak(text, start));
    if (cursor.offset <= end) {
      return {
        start: { key: cursor.key, offset: start },
        end: { key: cursor.key, offset: end },
      };
    }
  }
  return null;
}

export function orderedRange(keys: string[], a: Cursor, b: Cursor): NativeRange {
  const order = a.key === b.key ? a.offset - b.offset : keys.indexOf(a.key) - keys.indexOf(b.key);
  return order <= 0 ? { start: a, end: b } : { start: b, end: a };
}

export function selectionParts(rows: Body[], { start, end }: NativeRange) {
  const first = rows.findIndex(({ key }) => key === start.key);
  const last = rows.findIndex(({ key }) => key === end.key);
  if (first < 0 || last < first) return [];
  return rows.slice(first, last + 1).map((body) => ({
    body,
    from: body.key === start.key ? start.offset : 0,
    to: body.key === end.key ? end.offset : body.text.length,
  }));
}

export function copyRange(rows: Body[], range: NativeRange) {
  return selectionParts(rows, range)
    .map(({ body, from, to }) => body.text.slice(from, to).replace(/[\uFFFC\u200B]/g, ""))
    .filter(Boolean)
    .join("\n\n")
    .replace(/(\r?\n[ \t]*)+$/, "");
}

export function rangeGeometry(rows: Body[], range: NativeRange) {
  const boxes: { key: string; left: number; top: number; width: number; height: number }[] = [];
  const handles: Partial<Record<keyof NativeRange, Point>> = {};
  for (const { body, from, to } of selectionParts(rows, range)) {
    for (const line of body.lines) {
      // A valid insertion point need not paint any part of this line.
      // At a soft wrap prefer the next line for start, the previous for end.
      const startX = visibleX(line, from);
      const endX = visibleX(line, to);
      if (body.key === range.start.key && startX !== undefined) {
        handles.start = { x: startX, y: line.top };
      }
      if (body.key === range.end.key && endX !== undefined && !handles.end) {
        handles.end = { x: endX, y: line.top + line.height };
      }
      const begin = Math.max(0, from - line.start);
      const end = Math.min(line.xs.length - 1, to - line.start);
      if (end <= begin) continue;
      const a = line.xs[begin]!;
      const b = line.xs[end]!;
      const left = Math.max(line.clipLeft ?? -Infinity, Math.min(a, b));
      const right = Math.min(line.clipRight ?? Infinity, Math.max(a, b));
      if (right <= left) continue;
      boxes.push({
        key: `${body.key}:${line.start}`,
        left,
        width: right - left,
        top: line.top,
        height: line.height,
      });
    }
  }
  return { boxes, handles };
}
