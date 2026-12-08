import { afterEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { RunningCommandTicker } from "./running-command-ticker";

const FIRST_ACTIVITY = { id: "cmd-1", text: "git show cc72702aa" };
const SECOND_ACTIVITY = { id: "cmd-2", text: "npm run typecheck" };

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
