// Keep one recorder across Fast Refresh. The browser discards its reports on reload.
interface ConsoleErrorRecorder {
  reports: readonly string[];
  listeners: Set<() => void>;
}

type DevelopmentWindow = Window & {
  vorteoConsoleErrors?: ConsoleErrorRecorder;
  vorteoResizeObserverErrorGuard?: boolean;
};
const empty: readonly string[] = [];

const BENIGN_RESIZE_OBSERVER_MESSAGES = new Set([
  "ResizeObserver loop completed with undelivered notifications.",
  "ResizeObserver loop limit exceeded",
]);

/**
 * Chromium and WebKit fire a benign spec ErrorEvent (with `error === null`) when a ResizeObserver
 * callback defers remaining observations to the next animation frame (for example after an
 * intentional pre-paint measurement). Never suppress real Error instances.
 */
export function isBenignResizeObserverError(event: Pick<ErrorEvent, "error" | "message">): boolean {
  return event.error == null && BENIGN_RESIZE_OBSERVER_MESSAGES.has(event.message);
}

/**
 * Install before Expo's Metro runtime (`setupHMR`) so benign browser ResizeObserver loop
 * notifications neither emit `Web ERROR null` from Metro nor trigger the dev error notice.
 */
export function suppressBenignResizeObserverErrors(): void {
  if (typeof window === "undefined") return;
  const devWindow = window as DevelopmentWindow;
  if (devWindow.vorteoResizeObserverErrorGuard) return;
  devWindow.vorteoResizeObserverErrorGuard = true;
  window.addEventListener("error", (event) => {
    if (!isBenignResizeObserverError(event)) return;
    event.stopImmediatePropagation();
  });
}

function recorder() {
  return (window as DevelopmentWindow).vorteoConsoleErrors;
}

export function readConsoleErrors() {
  return recorder()?.reports ?? empty;
}

export function subscribeConsoleErrors(listener: () => void) {
  const listeners = recorder()?.listeners;
  listeners?.add(listener);
  return () => listeners?.delete(listener);
}

export function dismissConsoleErrors() {
  const state = recorder();
  if (!state) return;
  state.reports = empty;
  state.listeners.forEach((listener) => listener());
}

function describe(value: unknown): string {
  if (value instanceof Error) return value.stack || value.message;
  if (typeof value === "object" && value !== null) return "[object]";
  return String(value);
}

export function startDevelopmentConsoleCapture() {
  if (!__DEV__ || typeof window === "undefined" || recorder()) return;
  const state: ConsoleErrorRecorder = { reports: empty, listeners: new Set() };
  (window as DevelopmentWindow).vorteoConsoleErrors = state;
  let scheduled = false;
  function capture(args: readonly unknown[]) {
    const [first, ...rest] = args;
    let index = 0;
    const message = describe(first).replace(/%s/g, (token) =>
      index < rest.length ? describe(rest[index++]) : token,
    );
    const report = [message, ...rest.slice(index).map(describe)].join(" ").trim().slice(0, 6000);
    if (!report || state.reports.includes(report)) return;
    state.reports = [...state.reports.slice(-7), report];
    // React can log during render. Notify the notice after that render completes.
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      state.listeners.forEach((listener) => listener());
    });
  }
  const original = console.error;
  let forwarding = false;
  console.error = function (...args: unknown[]) {
    original.apply(console, args);
    if (!forwarding) capture(args);
  };
  function captureUncaught(kind: "error" | "unhandledrejection", value: unknown) {
    capture([value]);
    // Forward uncaught window events through Metro's console.error hook so live-dev metro.log
    // records them alongside direct console.error calls on every Lab footprint.
    forwarding = true;
    try {
      original.call(console, `[vorteo-dev-console:${kind}]`, value);
    } finally {
      forwarding = false;
    }
  }
  window.addEventListener("error", (event) => {
    if (isBenignResizeObserverError(event)) return;
    captureUncaught("error", event.error ?? event.message);
  });
  window.addEventListener("unhandledrejection", (event) =>
    captureUncaught("unhandledrejection", event.reason),
  );
}
