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

const NO_ROWS: ReadonlySet<string> = new Set();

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
 * The rows of a mounted list that moved to another group in the last moments. Each stays in the
 * set for the tint and its fade, then leaves it. Nothing is tinted on the list's first render.
 */
export function useBandChangeTints(bands: ReadonlyMap<string, string>): ReadonlySet<string> {
  const signature = useMemo(() => bandsSignature(bands), [bands]);
  const previous = useRef<ReadonlyMap<string, string> | null>(null);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const [tinted, setTinted] = useState<ReadonlySet<string>>(NO_ROWS);

  useEffect(() => {
    const next = bandsFromSignature(signature);
    const before = previous.current;
    previous.current = next;
    if (!before) return;
    const changed = rowsThatChangedBand(before, next);
    if (changed.length === 0) return;
    setTinted((current) => new Set([...current, ...changed]));
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setTinted((current) => {
        const remaining = new Set(current);
        for (const id of changed) remaining.delete(id);
        return remaining.size === 0 ? NO_ROWS : remaining;
      });
    }, BAND_CHANGE_TINT_MS + BAND_CHANGE_FADE_MS);
    timers.current.add(timer);
  }, [signature]);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  return tinted;
}
