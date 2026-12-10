// @vitest-environment jsdom
import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
import { disableReactRenderLogging } from "./react-render-logging.web";

const nodeRequire = createRequire(import.meta.url);

function hasDevtoolsDetail(options: unknown): boolean {
  const detail = (options as { detail?: { devtools?: unknown } } | undefined)?.detail;
  return detail?.devtools != null;
}

it("keeps React's development build from recording a performance entry per render", () => {
  const measure = vi.fn();
  const timeStamp = vi.fn();
  const originalMeasure = Object.getOwnPropertyDescriptor(performance, "measure");
  const originalTimeStamp = console.timeStamp;
  // React reads its logging gate once, when react-dom/client evaluates, so the test needs a
  // fresh copy. The worker's own copy goes back afterwards for the files that share it.
  const loaded = Object.entries(nodeRequire.cache).filter(([id]) =>
    id.includes("/node_modules/react-dom/"),
  );
  for (const [id] of loaded) delete nodeRequire.cache[id];
  const container = document.createElement("div");
  const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  try {
    Object.defineProperty(performance, "measure", {
      configurable: true,
      writable: true,
      value: measure,
    });
    console.timeStamp = timeStamp;

    disableReactRenderLogging();

    expect(console.timeStamp).toBe(timeStamp);
    const { act, createElement } = nodeRequire("react") as typeof import("react");
    const { createRoot } = nodeRequire("react-dom/client") as typeof import("react-dom/client");
    const Label = ({ text }: { text: string }) => createElement("span", null, text);
    const root = createRoot(container);
    act(() => root.render(createElement(Label, { text: "first" })));
    act(() => root.render(createElement(Label, { text: "second" })));
    expect(container.textContent).toBe("second");
    act(() => root.unmount());

    expect(measure.mock.calls.filter(([, options]) => hasDevtoolsDetail(options))).toEqual([]);
    expect(timeStamp).not.toHaveBeenCalled();
    // App code that measures its own work still records.
    performance.measure("app-work");
    expect(measure).toHaveBeenCalledWith("app-work");
  } finally {
    if (originalMeasure) Object.defineProperty(performance, "measure", originalMeasure);
    else Reflect.deleteProperty(performance, "measure");
    console.timeStamp = originalTimeStamp;
    for (const id of Object.keys(nodeRequire.cache))
      if (id.includes("/node_modules/react-dom/")) delete nodeRequire.cache[id];
    for (const [id, cached] of loaded) nodeRequire.cache[id] = cached;
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: actEnvironment });
  }
});
