import type { Query } from "@tanstack/react-query";
import { AppState } from "react-native";
import { isWeb } from "@/constants/platform";

/** How often a poll runs while someone uses the app, and while it stays visible without input. */
export interface PollCadence {
  activeMs: number;
  idleMs: number;
}

type Presence = "active" | "idle" | "hidden";
type PolledQuery = Pick<Query, "observers" | "isActive">;

/**
 * Reading a reply or watching an agent work still scrolls, points or types well within two
 * minutes, while a window left open overnight goes idle almost at once. Native has no idle
 * state: its screen lock backgrounds the app.
 */
const IDLE_AFTER_MS = 2 * 60_000;
const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "focus"];

let tracking = false;
let presence: Presence = "active";
let lastInputAt = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<(resumed: boolean) => void>();
const polledQueries = new Set<PolledQuery>();
const pollingIntervals = new WeakSet<object>();

function tracksInput(): boolean {
  return isWeb && typeof window !== "undefined";
}

function setPresence(next: Presence): void {
  if (next === presence) return;
  presence = next;
  for (const listener of listeners) listener(next === "active");
}

function armIdleTimer(delayMs: number): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(checkIdle, delayMs);
}

function checkIdle(): void {
  idleTimer = null;
  const quietMs = Date.now() - lastInputAt;
  if (quietMs < IDLE_AFTER_MS) armIdleTimer(IDLE_AFTER_MS - quietMs);
  else setPresence("idle");
}

function recordInput(): void {
  lastInputAt = Date.now();
  if (presence !== "idle") return;
  setPresence("active");
  armIdleTimer(IDLE_AFTER_MS);
}

function showApp(visible: boolean): void {
  if (!visible) {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    setPresence("hidden");
    return;
  }
  if (presence !== "hidden") return;
  lastInputAt = Date.now();
  setPresence("active");
  if (tracksInput()) armIdleTimer(IDLE_AFTER_MS);
}

function isPollingInterval(interval: unknown): boolean {
  return typeof interval === "function" && pollingIntervals.has(interval);
}

function pollingObservers(query: PolledQuery) {
  return (query.observers ?? []).filter((observer) =>
    isPollingInterval(observer.options.refetchInterval),
  );
}

function prunePolledQueries(): void {
  for (const query of polledQueries) {
    if (pollingObservers(query).length === 0) polledQueries.delete(query);
  }
}

/** Applies a new presence to each query polled through `pollingInterval` now, not at its next tick. */
function followPresence(resumed: boolean): void {
  for (const query of polledQueries) {
    const observers = pollingObservers(query);
    if (observers.length === 0) {
      polledQueries.delete(query);
      continue;
    }
    for (const observer of observers) observer.setOptions(observer.options);
    const enabled = observers.find((observer) => observer.options.enabled !== false);
    if (resumed && enabled && query.isActive()) void enabled.refetch({ cancelRefetch: false });
  }
}

function track(): void {
  if (tracking) return;
  tracking = true;
  listeners.add(followPresence);
  AppState.addEventListener("change", (state) => showApp(state === "active"));
  presence = AppState.currentState === "active" ? "active" : "hidden";
  if (!tracksInput()) return;
  lastInputAt = Date.now();
  for (const type of INPUT_EVENTS)
    window.addEventListener(type, recordInput, { capture: true, passive: true });
  if (presence === "active") armIdleTimer(IDLE_AFTER_MS);
}

function intervalFor(cadence: PollCadence): number | false {
  if (presence === "hidden") return false;
  return presence === "idle" ? cadence.idleMs : cadence.activeMs;
}

/**
 * A `refetchInterval` that polls at `activeMs` while someone uses the app, slows to `idleMs`
 * once the visible app has had no input for two minutes, and pauses while it is hidden. The
 * first input or return to view refetches at once.
 */
export function pollingInterval(cadence: PollCadence): (query: PolledQuery) => number | false;
export function pollingInterval<TQuery extends PolledQuery>(
  cadence: (query: TQuery) => PollCadence,
): (query: TQuery) => number | false;
export function pollingInterval<TQuery extends PolledQuery>(
  cadence: PollCadence | ((query: TQuery) => PollCadence),
): (query: TQuery) => number | false {
  function interval(query: TQuery): number | false {
    track();
    prunePolledQueries();
    polledQueries.add(query);
    return intervalFor(typeof cadence === "function" ? cadence(query) : cadence);
  }
  pollingIntervals.add(interval);
  return interval;
}

/** `pollingInterval` for a plain timer. Returns the function that stops it. */
export function startPolling(run: () => void, cadence: PollCadence | (() => PollCadence)) {
  track();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  function schedule(): void {
    if (stopped) return;
    const delayMs = intervalFor(typeof cadence === "function" ? cadence() : cadence);
    timer = delayMs === false ? null : setTimeout(tick, delayMs);
  }
  function tick(): void {
    timer = null;
    if (stopped) return;
    run();
    schedule();
  }
  function follow(resumed: boolean): void {
    if (stopped) return;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (resumed) run();
    schedule();
  }
  listeners.add(follow);
  schedule();
  return () => {
    if (stopped) return;
    stopped = true;
    listeners.delete(follow);
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
}
