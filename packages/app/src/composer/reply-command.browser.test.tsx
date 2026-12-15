import React, { act, isValidElement, useCallback, useMemo, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { useOwnerCommandConfirmation } from "./owner-command-confirm";
import { decideOwnerCommand, ownerCommandSubmission, showReplyCommand } from "./owner-command";
import { useOwnerCommandIntent, type OwnerCommandIntentReader } from "./owner-command-notice";
import type { ComposerTextSource } from "./text-source";
import { reconcileReplyCommandMarks, useReplyCommandMarks } from "./reply-command-marks";
import { useDraftStore } from "@/stores/draft-store";
import { FinishedReplyScope, ReplyCommandRunnerScope } from "./reply-command";

// The shared style stub drops `uniProps`, which give the code block its box and font, and the
// absolute fill that holds the question's backdrop to the window, which caps the card's height.
// `uniProps` get the app's real light theme.
vi.mock("react-native-unistyles", async (original) => {
  const actual = await original<typeof import("react-native-unistyles")>();
  const { createElement } = await import("react");
  // The production markdown renderer's styles read the whole theme; the stub's is partial.
  const { lightTheme: theme } = await import("@/styles/theme");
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

// The markdown renderers reach the app's navigation, which needs no router in this test.
vi.mock("expo-router", () => ({
  usePathname: () => "/",
  useLocalSearchParams: () => ({}),
  useGlobalSearchParams: () => ({}),
  router: { push: vi.fn(), replace: vi.fn(), navigate: vi.fn() },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), navigate: vi.fn() }),
}));

// The renderer's file links read through react-query; nothing here fetches.
const queryClient = new QueryClient();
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

/** An agent's finished reply holding one bash block, with the thread's real question. */
function Reply({
  code,
  runReply,
  source,
}: {
  code: string;
  runReply: (command: string) => void;
  /** The whole reply, when it is more than one closed bash block. */
  source?: string;
}) {
  const markdown = source ?? `Check it with:\n\n\`\`\`bash\n${code}\n\`\`\`\n`;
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
      {/* The production renderer: it prepares the markdown and reads the fences from it. */}
      <QueryClientProvider client={queryClient}>
        <FinishedReplyScope finished>
          <MarkdownRenderer text={markdown} />
        </FinishedReplyScope>
      </QueryClientProvider>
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

test("a block whose fence never closed gets no Run, even beside a closed block with its text", async () => {
  // A stopped reply: a closed block, then the same text in a block whose fence never came.
  const source = "First:\n\n```bash\necho ready\n```\n\nThen:\n\n```bash\necho ready\n";
  act(() => root.render(<Reply code="echo ready" runReply={vi.fn()} source={source} />));
  await expect.element(page.getByText("Then:")).toBeVisible();
  await expect.element(page.getByTestId("code-block-cannot-run-cut-off").first()).toBeVisible();
  expect(document.querySelectorAll('[data-testid="code-block-run"]')).toHaveLength(0);
  expect(document.querySelectorAll('[data-testid="code-block-cannot-run-cut-off"]')).toHaveLength(
    2,
  );
});

test("a block the renderer draws unclosed never gets Run, however the fences around it are laid out", async () => {
  // The parser renders each as two bash blocks; neither list fence ever closes.
  const indented = "First:\n\n```bash\necho ready\n```\n\n- Then:\n\n    ```bash\n    echo ready\n";
  const onMarker = "First:\n\n```bash\necho ready\n```\n\nThen:\n\n- ```bash\n  echo ready\n";
  // The list ends at the paragraph, and the parser starts a new block at the margin fence.
  const leftList =
    "First:\n\n```bash\necho ready\n```\n\n- Then:\n\n  ```bash\n  echo ready\n\nAfter the list.\n\n```\nnote\n```\n";
  // A fence marker inside an HTML comment, which the renderer removes before parsing.
  const commented =
    "First:\n\n```bash\necho ready\n```\n\nThen:\n\n<!--\n~~~\n-->\n\n```bash\necho ready\n";
  // A NUL, at which the web parser stops reading, before the second block's closing fence.
  const truncated =
    "First:\n\n```bash\necho ready\n```\n\nThen:\n\n```bash\necho ready\n\u0000```\n";
  // Three more ways md4c reads a reply differently from plain CommonMark.
  const processing = "First:\n\n```bash\necho ready\n```\n<?\n```\n?>\n```bash\necho ready\n";
  const tableRow =
    "First:\n\n```bash\necho ready\n```\n\n| a | b |\n| - | - |\n```\n\n```bash\necho ready\n";
  const tabbed = "First:\n\n```bash\ncd /tmp\n    ls\n```\n\nThen:\n\n```bash\ncd /tmp\n\tls\n";
  // A line separator in the info string: md4c still opens a shell fence there.
  const separated = "First:\n\n```bash\necho ready\n```\n\n```bash\u2028x\necho ready\n";
  // A lone surrogate before a multibyte character: the parser's glue drops the closing fence.
  const surrogate = "First:\n\n\ud800\u4e00\n\n```bash\necho ready\n```\n";
  for (const [source, blocks] of [
    [indented, 2],
    [onMarker, 2],
    [leftList, 3],
    [commented, 2],
    [truncated, 2],
    [processing, 2],
    [tableRow, 2],
    [tabbed, 2],
    [separated, 2],
    [surrogate, 1],
  ] as const) {
    act(() => root.render(<Reply code="echo ready" runReply={vi.fn()} source={source} />));
    await expect.element(page.getByText("First:")).toBeVisible();
    await expect
      .poll(() => document.querySelectorAll("[data-paseo-markdown-tag=pre]").length)
      .toBe(blocks);
    expect(document.querySelectorAll('[data-testid="code-block-run"]')).toHaveLength(0);
    act(() => root.render(null));
  }
});

/** A box's text as the draft owner publishes it: after the editor shows it, not with it. */
function publishedText(initial = "") {
  let text = initial;
  const listeners = new Set<() => void>();
  const source: ComposerTextSource = {
    getSnapshot: () => text,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const publish = (next: string) => {
    text = next;
    act(() => listeners.forEach((listener) => listener()));
  };
  return { source, publish };
}

test("Edit first's mark holds before the text is published, follows edits, and ends on replacement or emptying", () => {
  act(() => {
    useReplyCommandMarks.setState({ marks: {} });
  });
  const box = publishedText();
  let reader: OwnerCommandIntentReader | null = null;
  function Box({ thread }: { thread: string }) {
    reader = useOwnerCommandIntent(box.source, thread);
    return null;
  }
  act(() => root.render(<Box key="desktop" thread="thread-1" />));
  // Edit first fills the empty box; the draft store has not published the text yet.
  act(() => reader!.noteEditFirst("! git status --short"));
  expect(reader!.fromEditFirst("! git status --short")).toBe(true);
  box.publish("! git status --short");
  expect(reader!.fromEditFirst("! git status --short")).toBe(true);
  // The owner edits; the editor reports it at once, the store publishes it later.
  act(() => reader!.noteTyped("! git status --short -"));
  act(() => reader!.noteTyped("! git status --short -b"));
  box.publish("! git status --short -");
  expect(reader!.fromEditFirst("! git status --short -b")).toBe(true);
  box.publish("! git status --short -b");
  // The layout changes: the box mounts again with the same draft.
  act(() => root.render(<Box key="compact" thread="thread-1" />));
  expect(reader!.fromEditFirst("! git status --short -b")).toBe(true);
  // Another thread's box never has it.
  act(() => root.render(<Box key="other" thread="thread-2" />));
  expect(reader!.fromEditFirst("! git status --short -b")).toBe(false);
  // A different text put in its place, such as a restored earlier prompt: no longer the reply's.
  act(() => root.render(<Box key="back" thread="thread-1" />));
  box.publish("! rm -rf build");
  expect(reader!.fromEditFirst("! rm -rf build")).toBe(false);
  expect(useReplyCommandMarks.getState().marks["thread-1"]).toBeUndefined();
  // The same marked command put back after a refusal stays the reply's.
  act(() => reader!.noteEditFirst("! ls"));
  box.publish("! ls");
  expect(reader!.fromEditFirst("! ls")).toBe(true);
  // Emptied by the owner, as sending also does: the mark is gone.
  act(() => reader!.noteTyped(""));
  expect(reader!.fromEditFirst("! ls")).toBe(false);
  expect(useReplyCommandMarks.getState().marks["thread-1"]).toBeUndefined();
});

test("after a reload, an Edit-first draft is still the reply's; any other restored command asks as pasted", () => {
  act(() => {
    useReplyCommandMarks.setState({ marks: {} });
  });
  act(() => {
    useReplyCommandMarks.getState().setMark("thread-a", "! git status --short");
  });
  act(() => {
    useReplyCommandMarks.getState().setMark("thread-b", "! git status --short");
  });
  // A reload: the saved marks are all that is left beside the drafts.
  const saved = JSON.parse(JSON.stringify(useReplyCommandMarks.getState().marks));
  act(() => {
    useReplyCommandMarks.setState({ marks: {} });
  });
  act(() => {
    useReplyCommandMarks.setState({ marks: saved });
  });
  let reader: OwnerCommandIntentReader | null = null;
  function Box({ thread, text }: { thread: string; text: ComposerTextSource }) {
    reader = useOwnerCommandIntent(text, thread);
    return null;
  }
  const decide = (raw: string) => {
    const { text: submitted, typed } = ownerCommandSubmission(
      { text: raw.trim(), rawText: raw },
      reader!.typedAsCommand,
    );
    return decideOwnerCommand({
      text: submitted,
      hasAttachments: false,
      supported: true,
      typed,
      gesture: "send",
    }).action;
  };
  // The restored draft is the marked text: asked about as the reply's command.
  act(() =>
    root.render(
      <Box key="a" thread="thread-a" text={publishedText("! git status --short").source} />,
    ),
  );
  expect(reader!.fromEditFirst("! git status --short")).toBe(true);
  // The draft saved an older text than the mark: the mark does not match and counts for nothing.
  const older = publishedText();
  act(() => root.render(<Box key="b" thread="thread-b" text={older.source} />));
  older.publish("! git status");
  expect(reader!.fromEditFirst("! git status")).toBe(false);
  // Not typed key by key from "!", so it asks first, as pasted, also after more keys.
  expect(decide("! git status")).toBe("confirm");
  act(() => reader!.noteTyped("! git status -b"));
  expect(decide("! git status -b")).toBe("confirm");
  act(() => {
    useReplyCommandMarks.setState({ marks: {} });
  });
});

test("a mark ends with its draft, with no message box open, and belongs to one server's thread", () => {
  act(() => {
    useReplyCommandMarks.setState({ marks: {} });
  });
  const drafts = useDraftStore.getState();
  const serverA = "agent:server-a:agent-1";
  const serverB = "agent:server-b:agent-1";
  act(() => {
    drafts.editDraftText({ draftKey: serverA, text: "! git status --short" });
  });
  act(() => {
    useReplyCommandMarks.getState().setMark(serverA, "! git status --short");
  });
  // The same thread id on another server is another draft: it has no mark.
  let reader: OwnerCommandIntentReader | null = null;
  function Box({ draftKey }: { draftKey: string }) {
    reader = useOwnerCommandIntent(publishedText("! git status --short").source, draftKey);
    return null;
  }
  act(() => root.render(<Box key="b" draftKey={serverB} />));
  expect(reader!.fromEditFirst("! git status --short")).toBe(false);
  act(() => root.render(<Box key="a" draftKey={serverA} />));
  expect(reader!.fromEditFirst("! git status --short")).toBe(true);
  act(() => root.render(null));
  // With no box open, the thread is removed and its draft cleared: the command text goes too.
  act(() => {
    drafts.clearDraftInput({ draftKey: serverA });
  });
  expect(useReplyCommandMarks.getState().marks[serverA]).toBeUndefined();
  // An abandoned draft ends its mark the same way.
  act(() => {
    drafts.editDraftText({ draftKey: serverB, text: "! ls" });
  });
  act(() => {
    useReplyCommandMarks.getState().setMark(serverB, "! ls");
  });
  act(() => {
    drafts.clearDraftInput({ draftKey: serverB, lifecycle: "abandoned" });
  });
  expect(useReplyCommandMarks.getState().marks[serverB]).toBeUndefined();
  act(() => {
    useDraftStore.setState({ drafts: {} });
  });
});

test("after both stores are read back, a mark that no longer matches its draft is dropped", () => {
  const key = "agent:server-a:agent-2";
  // Saved apart: the draft now holds another text, as an older app might have left it.
  act(() => {
    useDraftStore.setState({ drafts: {} });
  });
  act(() => {
    useDraftStore.getState().editDraftText({ draftKey: key, text: "! rm -rf build" });
  });
  act(() => {
    useReplyCommandMarks.setState({ marks: { [key]: "! git status --short" } });
  });
  act(() => {
    reconcileReplyCommandMarks();
  });
  expect(useReplyCommandMarks.getState().marks[key]).toBeUndefined();
  // The owner then types the old command in one edit: it is the owner's own, not the reply's.
  let reader: OwnerCommandIntentReader | null = null;
  const box = publishedText("! rm -rf build");
  function Box() {
    reader = useOwnerCommandIntent(box.source, key);
    return null;
  }
  act(() => root.render(<Box />));
  act(() => reader!.noteTyped("! git status --short"));
  expect(reader!.fromEditFirst("! git status --short")).toBe(false);
  act(() => {
    useDraftStore.setState({ drafts: {} });
  });
});
