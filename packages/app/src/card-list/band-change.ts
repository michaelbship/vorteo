import { useEffect, useMemo, useRef, useState } from "react";

/** How long a row that moved to another group stays tinted, and how long the tint takes to fade. */
export const BAND_CHANGE_TINT_MS = 1600;
export const BAND_CHANGE_FADE_MS = 400;

/**
 * Rows whose group changed between two renders of a list. A row seen for the first time is not
 * one: the tint marks a move the reader could watch, never a list appearing or a row arriving.
 */
export function rowsThatChangedBand(
  previous: ReadonlyMap<string, string>,
  next: ReadonlyMap<string, string>,
): string[] {
  const changed: string[] = [];
  for (const [id, band] of next) {
    const before = previous.get(id);
    if (before !== undefined && before !== band) changed.push(id);
  }
  return changed;
}

/** Each tinted row and the move that tinted it. A later move of the same row gets a new number. */
export type BandChangeTints = ReadonlyMap<string, number>;

const NO_TINTS: BandChangeTints = new Map();

const ROW_SEPARATOR = "\u0001";
const FIELD_SEPARATOR = "\u0000";

function bandsSignature(bands: ReadonlyMap<string, string>): string {
  return [...bands].map(([id, band]) => `${id}${FIELD_SEPARATOR}${band}`).join(ROW_SEPARATOR);
}

function bandsFromSignature(signature: string): Map<string, string> {
  const bands = new Map<string, string>();
  if (!signature) return bands;
  for (const entry of signature.split(ROW_SEPARATOR)) {
    const [id, band] = entry.split(FIELD_SEPARATOR);
    bands.set(id, band);
  }
  return bands;
}

/**
 * The rows of a list on screen that moved to another group in the last moments, each with the
 * number of the move that tinted it, so a second move restarts the tint instead of being lost.
 * Each row stays in the map for the tint and its fade after its latest move, then leaves it.
 * Nothing is tinted on the list's first render, and nothing is tracked while `visible` is false:
 * a list that opens again starts fresh, so it never shows a move made while it was hidden.
 */
export function useBandChangeTints(
  bands: ReadonlyMap<string, string>,
  visible: boolean,
): BandChangeTints {
  const signature = useMemo(() => bandsSignature(bands), [bands]);
  const previous = useRef<ReadonlyMap<string, string> | null>(null);
  const moveCount = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const [tints, setTints] = useState<BandChangeTints>(NO_TINTS);

  useEffect(() => {
    if (!visible) {
      previous.current = null;
      for (const timer of timers.current) clearTimeout(timer);
      timers.current.clear();
      setTints(NO_TINTS);
      return;
    }
    const next = bandsFromSignature(signature);
    const before = previous.current;
    previous.current = next;
    if (!before) return;
    const changed = rowsThatChangedBand(before, next);
    if (changed.length === 0) return;
    moveCount.current += 1;
    const move = moveCount.current;
    setTints((current) => {
      const updated = new Map(current);
      for (const id of changed) updated.set(id, move);
      return updated;
    });
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setTints((current) => {
        const remaining = new Map(current);
        // A row that moved again since keeps the tint of its newer move.
        for (const id of changed) if (remaining.get(id) === move) remaining.delete(id);
        return remaining.size === 0 ? NO_TINTS : remaining;
      });
    }, BAND_CHANGE_TINT_MS + BAND_CHANGE_FADE_MS);
    timers.current.add(timer);
  }, [signature, visible]);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  return tints;
}
