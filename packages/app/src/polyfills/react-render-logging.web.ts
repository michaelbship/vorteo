// React's development build records a performance entry for every rendered component
// (`performance.measure` with `detail.devtools`, or `console.timeStamp`) to draw its Components
// and Scheduler tracks in the browser's Performance panel. The browser never clears those
// entries, so a long-lived development page grows until the renderer crashes.
//
// To get the tracks back while profiling, run
// `localStorage.setItem("vorteo.reactPerformanceTracks", "1")` in the console and reload.
const REACT_PERFORMANCE_TRACKS_KEY = "vorteo.reactPerformanceTracks";

function wantsReactPerformanceTracks(): boolean {
  try {
    return globalThis.localStorage?.getItem(REACT_PERFORMANCE_TRACKS_KEY) === "1";
  } catch {
    // Storage access throws when the browser blocks it.
    return false;
  }
}

function hasDevtoolsDetail(options: unknown): boolean {
  if (typeof options !== "object" || options === null) return false;
  const { detail } = options as { detail?: unknown };
  if (typeof detail !== "object" || detail === null) return false;
  return (detail as { devtools?: unknown }).devtools != null;
}

// Second lock, in case a React upgrade changes the gate below: drop the entries themselves.
// React ignores the return value of `performance.measure`.
function dropDevtoolsMeasures(): void {
  if (typeof performance === "undefined" || typeof performance.measure !== "function") return;
  const measure = performance.measure;
  performance.measure = function measureUnlessDevtools(
    this: Performance,
    ...args: Parameters<Performance["measure"]>
  ) {
    if (hasDevtoolsDetail(args[1])) return undefined as unknown as PerformanceMeasure;
    return Reflect.apply(measure, this, args);
  };
}

// React decides once, while react-dom/client evaluates, whether to log renders: it requires
// `console.timeStamp` and `performance.measure` to be functions. Hiding `console.timeStamp` for
// that moment turns the logging and its prop diffing off for the life of the page.
function loadReactDomWithoutRenderLogging(): void {
  if (typeof console === "undefined" || typeof console.timeStamp !== "function") return;
  const timeStamp = console.timeStamp;
  try {
    (console as { timeStamp?: Console["timeStamp"] }).timeStamp = undefined;
    // A require, not an import: imports are hoisted above the line that hides the function.
    // oxlint-disable-next-line import/no-unassigned-import -- Loaded only to evaluate it here.
    require("react-dom/client");
  } finally {
    console.timeStamp = timeStamp;
  }
}

/** Only for development builds, and only before anything else loads react-dom/client. */
export function disableReactRenderLogging(): void {
  if (wantsReactPerformanceTracks()) return;
  dropDevtoolsMeasures();
  loadReactDomWithoutRenderLogging();
}

// Runs on import so that install-early can place it ahead of every other module.
if (__DEV__) disableReactRenderLogging();
