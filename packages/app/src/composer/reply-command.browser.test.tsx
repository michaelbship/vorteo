import React, { act, isValidElement, useCallback, useMemo, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EnrichedMarkdownText } from "react-native-enriched-markdown";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { WEB_RENDERERS } from "@/components/markdown/renderers";
import { showReplyCommand } from "./owner-command";
import { useOwnerCommandConfirmation } from "./owner-command-confirm";
import { FinishedReplyScope, ReplyCommandRunnerScope } from "./reply-command";

// The shared style stub drops `uniProps`, which give the code block its box and font, and the
// absolute fill that holds the question's backdrop to the window, which caps the card's height.
vi.mock("react-native-unistyles", async (original) => {
  const actual = await original<typeof import("react-native-unistyles")>();
  const { createElement } = await import("react");
  const { theme } = actual.useUnistyles();
  const fill = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 } as const;
  return {
    ...actual,
    StyleSheet: { ...actual.StyleSheet, absoluteFill: fill, absoluteFillObject: fill },
    withUnistyles:
      (Component: React.ComponentType<Record<string, unknown>>) =>
      ({ uniProps, ...props }: { uniProps?: (theme: unknown, rt: unknown) => object }) =>
        createElement(Component, { ...props, ...uniProps?.(theme, {}) }),
  };
});

let root: Root;
let container: HTMLDivElement;
let sheet: ReactNode = null;

beforeEach(async () => {
  await page.viewport(1400, 900);
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// The reply renderer's own parser settings.
const MD4C_FLAGS = { latexMath: false, hardSoftBreaks: true, admonitions: true };

/** An agent's finished reply holding one bash block, with the thread's real question. */
function Reply({ code, runReply }: { code: string; runReply: (command: string) => void }) {
  const markdown = `Check it with:\n\n\`\`\`bash\n${code}\n\`\`\`\n`;
  const confirmation = useOwnerCommandConfirmation({
    target: "on host-mac as owner",
    folder: "/work/project",
    thread: "thread-1",
    run: () => {
      throw new Error("A reply's command must not take the message box's path");
    },
    declined: () => undefined,
    runReply,
    edit: () => undefined,
    canEdit: true,
  });
  sheet = confirmation.sheet;
  const { askReply } = confirmation;
  const runner = useMemo(() => ({ ask: askReply, busy: false }), [askReply]);
  const askDirectly = useCallback(() => askReply(code), [askReply, code]);
  return (
    <ReplyCommandRunnerScope runner={runner}>
      <FinishedReplyScope finished source={markdown}>
        <EnrichedMarkdownText
          markdown={markdown}
          flavor="github"
          md4cFlags={MD4C_FLAGS}
          renderers={WEB_RENDERERS}
        />
      </FinishedReplyScope>
      {/* Opens the question without the block's button, as a later caller might. */}
      <button type="button" data-testid="ask-directly" onClick={askDirectly}>
        ask
      </button>
      {confirmation.sheet}
    </ReplyCommandRunnerScope>
  );
}

const runIcon = () => page.getByTestId("code-block-run");
const question = () => page.getByTestId("owner-command-confirm");
const runCommand = () => page.getByTestId("owner-command-confirm-run");
const cancel = () => page.getByTestId("owner-command-confirm-cancel");
const shownText = () =>
  document.querySelector('[data-testid="owner-command-confirm-command"]')?.textContent;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The question's own Run command handler, reached past its button. */
function pressRunHandler(): boolean {
  return pressIn(sheet);
}

function pressIn(node: ReactNode): boolean {
  if (!isValidElement<Record<string, unknown>>(node)) {
    return Array.isArray(node) && node.some((child) => pressIn(child as ReactNode));
  }
  const props = node.props;
  if (props.testID === "owner-command-confirm-run" && typeof props.onPress === "function") {
    act(() => (props.onPress as () => void)());
    return true;
  }
  return [props.children, props.footer].some((child) => pressIn(child as ReactNode));
}

test("Run asks first, shows exactly the text that runs, and keeps it if the reply changes", async () => {
  const runReply = vi.fn();
  // Characters that draw nothing, reverse what follows, or pass for Latin letters.
  const asked = "echo safe\u200B; printf '\u202Edone' # pyp\u0456.org\nls -la";
  act(() => root.render(<Reply code={asked} runReply={runReply} />));

  await runIcon().click();
  await expect.element(question()).toBeVisible();
  // A press in the first moment, where a double click on Run would land, does nothing; nor
  // does the handler itself, reached past the disabled button.
  act(() =>
    document.querySelector<HTMLElement>('[data-testid="owner-command-confirm-run"]')?.click(),
  );
  expect(pressRunHandler()).toBe(true);
  expect(runReply).not.toHaveBeenCalled();
  await expect.poll(shownText).toBe(showReplyCommand(asked));
  expect(shownText()).toContain("\u27E8U+0456\u27E9");
  await expect.element(runCommand()).toBeDisabled();

  // The reply is replaced while the question is open. The question keeps what it showed.
  act(() => root.render(<Reply code="echo replaced" runReply={runReply} />));
  await expect.poll(() => container.textContent).toContain("echo replaced");
  await expect.element(runCommand()).toBeEnabled();
  await runCommand().click();
  expect(runReply).toHaveBeenCalledTimes(1);
  expect(runReply).toHaveBeenCalledWith(asked);
});

test("a shell block over the limits says why and gets no Run; one at the limit is offered whole", async () => {
  const runReply = vi.fn();
  const lines = Array.from(
    { length: 20 },
    (_, index) => `echo line-${String(index + 1).padStart(2, "0")} ${"x".repeat(32)}`,
  );
  act(() =>
    root.render(<Reply code={[...lines, "echo line-21"].join("\n")} runReply={runReply} />),
  );
  await expect.element(page.getByTestId("code-block-cannot-run-too-long")).toBeVisible();
  await expect.element(runIcon()).not.toBeInTheDocument();

  act(() => root.render(<Reply code={lines.join("\n")} runReply={runReply} />));
  await expect.element(page.getByTestId("code-block-cannot-run-too-long")).not.toBeInTheDocument();
  await runIcon().click();
  await expect.poll(shownText).toBe(lines.join("\n"));
  // At 1400 by 900 the whole command is in view at once: Run command opens without scrolling.
  await expect.element(runCommand()).toBeEnabled();
});

test("Run command waits until each new command has been in view", async () => {
  const runReply = vi.fn();
  // A short command fits at 1400 by 900: its question opens Run command, and is cancelled.
  act(() => root.render(<Reply code="echo short" runReply={runReply} />));
  await runIcon().click();
  await expect.element(runCommand()).toBeEnabled();
  await cancel().click();
  await expect.element(question()).not.toBeInTheDocument();

  // On a short window the next question starts again: its end is below the fold, so Run
  // command stays shut until the owner scrolls there.
  await page.viewport(1400, 420);
  const lines = Array.from({ length: 20 }, (_, index) => `echo line-${index + 1}`);
  act(() => root.render(<Reply code={lines.join("\n")} runReply={runReply} />));
  await runIcon().click();
  await expect.element(question()).toBeVisible();
  await pause(1_200);
  await expect.element(runCommand()).toBeDisabled();
  act(() =>
    document
      .querySelector('[data-testid="owner-command-confirm-command-end"]')
      ?.scrollIntoView({ block: "end" }),
  );
  await expect.element(runCommand()).toBeEnabled();
  await runCommand().click();
  expect(runReply).toHaveBeenCalledWith(lines.join("\n"));
});

test("where nothing can watch the question, there is no Run and Run command stays shut", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const runReply = vi.fn();
  act(() => root.render(<Reply code="echo short" runReply={runReply} />));
  await expect.poll(() => container.textContent).toContain("echo short");
  await expect.element(runIcon()).not.toBeInTheDocument();
  // Asked some other way, the question still cannot see the command, so it does not run it.
  await page.getByTestId("ask-directly").click();
  await expect.element(question()).toBeVisible();
  await pause(1_200);
  await expect.element(runCommand()).toBeDisabled();
  expect(pressRunHandler()).toBe(true);
  expect(runReply).not.toHaveBeenCalled();
});
