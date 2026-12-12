import { afterEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { RunningCommandTicker } from "./running-command-ticker";

const FIRST_ACTIVITY = { id: "cmd-1", text: "git show cc72702aa" };
const SECOND_ACTIVITY = { id: "cmd-2", text: "npm run typecheck" };
const THOUGHT_PARTIAL = {
  id: "t-1",
  kind: "thought" as const,
  text: "Inspecting sidebar",
};
const THOUGHT_EXTENDED = {
  id: "t-1",
  kind: "thought" as const,
  text: "Inspecting sidebar spacing",
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  root?.unmount();
  root = null;
  container?.remove();
  container = null;
});

describe("RunningCommandTicker", () => {
  it("types the latest command and deletes/retypes when a newer command runs", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    flushSync(() => {
      root!.render(<RunningCommandTicker activity={FIRST_ACTIVITY} active />);
    });

    const tickerEl = page.getByTestId("turn-working-command-ticker").element();
    await expect.poll(() => tickerEl.textContent, { timeout: 3000 }).toBe("git show cc72702aa");

    flushSync(() => {
      root!.render(<RunningCommandTicker activity={SECOND_ACTIVITY} active />);
    });

    await expect.poll(() => tickerEl.textContent, { timeout: 3000 }).toBe("npm run typecheck");
  });

  it("streams live thinking tokens seamlessly and transitions to a command", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    flushSync(() => {
      root!.render(<RunningCommandTicker activity={THOUGHT_PARTIAL} active />);
    });

    const tickerEl = page.getByTestId("turn-working-command-ticker").element();
    await expect.poll(() => tickerEl.textContent, { timeout: 3000 }).toBe("Inspecting sidebar");

    flushSync(() => {
      root!.render(<RunningCommandTicker activity={THOUGHT_EXTENDED} active />);
    });

    await expect
      .poll(() => tickerEl.textContent, { timeout: 3000 })
      .toBe("Inspecting sidebar spacing");

    flushSync(() => {
      root!.render(<RunningCommandTicker activity={FIRST_ACTIVITY} active />);
    });

    await expect.poll(() => tickerEl.textContent, { timeout: 3000 }).toBe("git show cc72702aa");
  });

  it("renders nothing when no command has run in the current turn", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    flushSync(() => {
      root!.render(<RunningCommandTicker activity={null} active />);
    });

    expect(container.querySelector('[data-testid="turn-working-command-ticker"]')).toBeNull();
  });
});
