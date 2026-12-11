import type { AgentQuestion } from "@getpaseo/protocol/agent-questions";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  WHY_BULLETS_7E2C9A41,
  WHY_BULLETS_8B2E5C71,
  WHY_DENSE_REFERENCES,
  WHY_LEGACY_PARAGRAPH,
  WHY_NESTED,
  WHY_NUMBERED_1D6F3A8C,
} from "./question-why.fixtures";

// The Open questions card as the owner sees it, with a question's `why` in Markdown. The same
// stand-ins as forge-links.browser.test.tsx.
const mocks = vi.hoisted(() => ({
  openExternalUrl: vi.fn(async () => true),
}));

vi.mock("expo-router", () => ({
  usePathname: () => "/",
  useLocalSearchParams: () => ({}),
  useGlobalSearchParams: () => ({}),
  router: { push: vi.fn(), replace: vi.fn(), navigate: vi.fn() },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), navigate: vi.fn() }),
}));
vi.mock("@/previews/use-previews", () => ({
  usePreviewsHttpBase: () => null,
}));
vi.mock("@/hooks/use-action-error", () => ({
  useReportActionError: () => vi.fn(),
}));
vi.mock("@/components/toast-host", () => ({
  ToastHost: () => null,
}));
vi.mock("./expanded-modal", () => ({
  ExpandedOpenQuestionsModal: () => null,
}));
vi.mock("@/agent-stream/use-card-disclosure", () => ({
  CardDisclosureLayoutContext: React.createContext(null),
  useCardDisclosure: () => [true, vi.fn()],
}));
vi.mock("@/utils/open-external-url", () => ({
  openExternalUrl: mocks.openExternalUrl,
}));
// A fenced code block shows its code. The real block takes its box from a theme mapping that the
// test stub's withUnistyles drops (loose end test-stub-withunistyles-drops-mapping), so it
// cannot render here; chat renders it in the app.
vi.mock("@/components/highlighted-code-block", () => ({
  HighlightedCodeBlock: ({ code }: { code: string }) => <pre>{code}</pre>,
}));

import { OpenQuestion } from "./card";
import { OwnerQuestion } from "@/screens/factory/owner-answer-panel";

// "before" when this runs on the code before the change; the pictures go to the coordinator.
const TAG =
  (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_QM_TAG ?? "after";
const CAPTURES = ".vitest-screenshots/question-markdown";
const EMPTY_TASKS: never[] = [];
const NOOP = () => {};
const FORGE_CONTEXT = { forge: "github", remoteUrl: "git@github.com:example-org/vorteo.git" };
const WIDTHS = [
  { label: "wide", width: 1280, height: 1000 },
  { label: "phone", width: 390, height: 1400 },
] as const;

function question(id: string, why: string, extra: Partial<AgentQuestion> = {}): AgentQuestion {
  return {
    id,
    question: "Install the combined build on Rapid?",
    why,
    recommendedDefault: "Install",
    askedAt: "2026-12-11T12:00:00Z",
    askedBy: "agent-coordinator",
    status: "open",
    input: {
      kind: "choice",
      options: [
        { id: "install", label: "Install", description: "Restart once turns finish." },
        { id: "wait", label: "Wait" },
      ],
    },
    recommendedOptionIds: ["install"],
    ...extra,
  };
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  root?.unmount();
  root = null;
  container?.remove();
  container = null;
  mocks.openExternalUrl.mockClear();
});

async function mount(element: React.ReactElement, width: number, height: number) {
  await page.viewport(width, height);
  container = document.createElement("div");
  container.style.width = `${Math.min(width, 720)}px`;
  document.body.appendChild(container);
  root = createRoot(container);
  // The app's root provides a query client; the Markdown renderer's file links read it.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  flushSync(() =>
    root!.render(<QueryClientProvider client={client}>{element}</QueryClientProvider>),
  );
}

function card(q: AgentQuestion) {
  return (
    <OpenQuestion
      question={q}
      tasks={EMPTY_TASKS}
      first
      canAnswer
      pending={false}
      onAnswer={NOOP}
      forgeContext={FORGE_CONTEXT}
    />
  );
}

/** The element whose own text is exactly `text`, inside `scope`. */
function byText(scope: Element, text: string): HTMLElement {
  const found = Array.from(scope.querySelectorAll<HTMLElement>("*")).find(
    (element) =>
      element.textContent?.trim() === text &&
      !Array.from(element.children).some((child) => child.textContent?.trim() === text),
  );
  if (!found) throw new Error(`no element with the text "${text}"`);
  return found;
}

describe("a question's why in Markdown", () => {
  for (const { label, width, height } of WIDTHS) {
    it(`${label}: nested bullets, a numbered list, bold and code`, async () => {
      await mount(card(question("q-nested", WHY_NESTED)), width, height);
      const why = page.getByTestId("open-question-why-q-nested");
      await expect.element(why).toBeVisible();
      await page.screenshot({ path: `${CAPTURES}-${TAG}-nested-${label}.png` });
      const scope = why.element();
      // The marks are formatting, not text.
      expect(scope.textContent).not.toContain("**");
      expect(scope.textContent).not.toContain("`");
      const bold = byText(scope, "The install restarts Rapid once");
      expect(Number(getComputedStyle(bold).fontWeight)).toBeGreaterThanOrEqual(600);
      // A sub-bullet sits to the right of its parent bullet.
      const parent = byText(scope, "Account order").getBoundingClientRect();
      const child = byText(
        scope,
        "Settings › Accounts decides the picker order.",
      ).getBoundingClientRect();
      expect(child.left).toBeGreaterThan(parent.left + 8);
      // A numbered step keeps its own line.
      const first = byText(scope, "Read the change list above.").getBoundingClientRect();
      expect(first.top).toBeGreaterThan(child.top);
    });
  }

  it("keeps forge references and links working", async () => {
    await mount(card(question("q-links", WHY_NESTED)), 1280, 1000);
    await expect.element(page.getByTestId("open-question-why-q-links")).toBeVisible();
    await page.getByTestId("open-question-why-q-links").getByText("#840").click();
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(
      "https://github.com/example-org/vorteo/issues/840",
    );
  });

  for (const { label, width, height } of WIDTHS) {
    it(`${label}: today's real questions`, async () => {
      for (const [name, why] of [
        ["1d6f3a8c", WHY_NUMBERED_1D6F3A8C],
        ["7e2c9a41", WHY_BULLETS_7E2C9A41],
        ["8b2e5c71", WHY_BULLETS_8B2E5C71],
        ["legacy", WHY_LEGACY_PARAGRAPH],
      ] as const) {
        await mount(card(question(`q-${name}`, why)), width, height);
        await expect.element(page.getByTestId(`open-question-why-q-${name}`)).toBeVisible();
        await page.screenshot({ path: `${CAPTURES}-${TAG}-${name}-${label}.png` });
        root?.unmount();
        container?.remove();
      }
      root = null;
      container = null;
    });
  }

  it("a single unstructured paragraph keeps the earlier layout", async () => {
    // Split before a sentence that starts with a forge reference, as before.
    await mount(card(question("q-dense", WHY_DENSE_REFERENCES)), 1280, 1000);
    const dense = page.getByTestId("open-question-why-q-dense").element();
    expect(dense.children.length).toBe(4);
    root?.unmount();
    container?.remove();
    // A paragraph with no references stays one block, as before.
    await mount(card(question("q-legacy", WHY_LEGACY_PARAGRAPH)), 1280, 1000);
    const legacy = page.getByTestId("open-question-why-q-legacy").element();
    expect(legacy.textContent).toBe(WHY_LEGACY_PARAGRAPH);
  });

  it("an option description and a recommended default show their line breaks", async () => {
    const options = question("q-options", "Pick one.", {
      input: {
        kind: "choice",
        options: [
          { id: "a", label: "A", description: "First line\nSecond line" },
          { id: "b", label: "B", description: "One line" },
        ],
      },
      recommendedOptionIds: ["a"],
    });
    await mount(card(options), 1280, 1000);
    const scope = page.getByTestId("open-question-why-q-options").element().parentElement!;
    const two = byText(scope, "First line\nSecond line").getBoundingClientRect();
    const one = byText(scope, "One line").getBoundingClientRect();
    expect(two.height).toBeGreaterThan(one.height * 1.5);
    root?.unmount();
    container?.remove();

    const text = question("q-text", "Write it.", {
      recommendedDefault: "Line one\nLine two",
      input: { kind: "text" },
      recommendedOptionIds: undefined,
    });
    await mount(card(text), 1280, 1000);
    const textScope = page.getByTestId("open-question-why-q-text").element().parentElement!;
    const field = textScope.querySelector("textarea");
    expect(field?.value).toBe("Line one\nLine two");
  });
});

const PANEL_MARKDOWN = { id: "e1", question: "Ship it?", why: WHY_NESTED };
const PANEL_LEGACY = { id: "e2", question: "Ship it?", why: WHY_DENSE_REFERENCES };

// Agent text must not load a remote image on the owner's device: every form Markdown accepts.
const PROBE = "https://qm-probe.test/p.png";
const IMAGE_FORMS: [string, string][] = [
  ["inline", `Look:\n\n![x](${PROBE})`],
  ["HTML img", `Look:\n\n<img src="${PROBE}" alt="x">`],
  ["reference-style", `Look:\n\n![x][1]\n\n[1]: ${PROBE}`],
  ["single-quoted title", `Look:\n\n![x](${PROBE} 'a')`],
  ["parenthesised title", `Look:\n\n![x](${PROBE} (a))`],
  ["destination on the next line", `Look:\n\n![x](\n${PROBE})`],
  ["after an escaped backtick", `Look:\n\n\\\`![x](${PROBE})\``],
  ["after mixed fences", `\`\`\`\n~~~\n\`\`\`\n<img src="${PROBE}">\n![y](${PROBE})`],
  ["HTML video", `Look:\n\n<video src="${PROBE}"></video>`],
  ["HTML iframe", `Look:\n\n<iframe src="${PROBE}"></iframe>`],
];

/** Records every image load or fetch the page starts toward the probe host. */
function watchProbe() {
  const seen: string[] = [];
  // Every element kind that can fetch from its src attribute.
  const kinds = [HTMLImageElement, HTMLMediaElement, HTMLIFrameElement, HTMLSourceElement];
  const descriptors = kinds.map(
    (kind) => [kind, Object.getOwnPropertyDescriptor(kind.prototype, "src")!] as const,
  );
  for (const [kind, descriptor] of descriptors) {
    Object.defineProperty(kind.prototype, "src", {
      ...descriptor,
      set(value: string) {
        if (String(value).includes("qm-probe.test")) seen.push(`${kind.name} ${value}`);
        descriptor.set!.call(this, value);
      },
    });
  }
  const fetchBefore = window.fetch;
  window.fetch = (input, init) => {
    if (String(input instanceof Request ? input.url : input).includes("qm-probe.test"))
      seen.push(`fetch ${String(input)}`);
    return fetchBefore(input, init);
  };
  return {
    seen,
    /** Requests the page actually made, however they started (an attribute set by markup too). */
    requests: () =>
      performance
        .getEntriesByType("resource")
        .map((entry) => entry.name)
        .filter((name) => name.includes("qm-probe.test")),
    stop() {
      for (const [kind, descriptor] of descriptors)
        Object.defineProperty(kind.prototype, "src", descriptor);
      window.fetch = fetchBefore;
    },
  };
}

describe("no image loads from a question's why", () => {
  for (const [name, why] of IMAGE_FORMS) {
    it(`${name}: no image element and no request`, async () => {
      const probe = watchProbe();
      try {
        await mount(card(question("q-image", why)), 1280, 1000);
        const scope = page.getByTestId("open-question-why-q-image");
        await expect.element(scope).toBeVisible();
        // Give any image load a moment to start.
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(scope.element().querySelectorAll("img, video, audio, iframe, source")).toHaveLength(
          0,
        );
        expect(probe.seen).toEqual([]);
        expect(probe.requests()).toEqual([]);
      } finally {
        probe.stop();
      }
    });
  }
});

describe("ordinary prose stays prose", () => {
  it("single * and _ keep the earlier layout, with no italics", async () => {
    const why = "Matches *.txt and *.md files.";
    await mount(card(question("q-glob", why)), 1280, 1000);
    const scope = page.getByTestId("open-question-why-q-glob").element();
    expect(scope.textContent).toBe(why);
    const italic = Array.from(scope.querySelectorAll<HTMLElement>("*")).filter(
      (element) => getComputedStyle(element).fontStyle === "italic",
    );
    expect(italic).toEqual([]);
  });
});

describe("the Factory owner panel reads the same", () => {
  it("Markdown", async () => {
    await mount(
      <OwnerQuestion
        question={PANEL_MARKDOWN}
        projectId="p1"
        showControls={false}
        canAnswer={false}
        revision={1}
        onAnswer={NOOP}
      />,
      390,
      1000,
    );
    const why = page.getByTestId("factory-owner-question-why");
    await expect.element(why).toBeVisible();
    await page.screenshot({ path: `${CAPTURES}-${TAG}-factory-panel-phone.png` });
    expect(why.element().textContent).not.toContain("**");
    const parent = byText(why.element(), "Account order").getBoundingClientRect();
    const child = byText(
      why.element(),
      "Settings › Accounts decides the picker order.",
    ).getBoundingClientRect();
    expect(child.left).toBeGreaterThan(parent.left + 8);
  });

  it("legacy single paragraph", async () => {
    await mount(
      <OwnerQuestion
        question={PANEL_LEGACY}
        projectId="p1"
        showControls={false}
        canAnswer={false}
        revision={1}
        onAnswer={NOOP}
      />,
      1280,
      1000,
    );
    const why = page.getByTestId("factory-owner-question-why");
    await expect.element(why).toBeVisible();
    expect(why.element().children.length).toBeGreaterThan(3);
  });
});
