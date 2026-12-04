// Keep one recorder across Fast Refresh. The browser discards its reports on reload.
interface ConsoleErrorRecorder {
  reports: readonly string[];
  listeners: Set<() => void>;
}

type DevelopmentWindow = Window & { vorteoConsoleErrors?: ConsoleErrorRecorder };
const empty: readonly string[] = [];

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
  console.error = function (...args: unknown[]) {
    original.apply(console, args);
    capture(args);
  };
  window.addEventListener("error", (event) => capture([event.error ?? event.message]));
  window.addEventListener("unhandledrejection", (event) => capture([event.reason]));
}
