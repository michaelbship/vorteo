// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The title tag measures the title (review N1 of feat/system-section, 11 December): only a
// disclosure with a tag may do so, so the agent stream's cards store no width and do not
// render again for it.

const titles = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("@/vorton-touch", () => ({ useVortonTouch: () => false }));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => children,
  TooltipContent: () => null,
  TooltipText: () => null,
}));
// Records the props the disclosure gives its title.
vi.mock("@/components/ui/truncated-text", () => ({
  TruncatedText: (props: Record<string, unknown> & { children?: React.ReactNode }) => {
    titles.push(props);
    return <span data-testid={String(props.testID)}>{props.children}</span>;
  },
}));

import { CardDisclosure } from "./card-disclosure";

const ICON = <span />;
const TAG = {
  full: <span>Update ready</span>,
  short: <span>Update</span>,
  measure: <span>Update ready</span>,
};

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  titles.length = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("CardDisclosure title measuring", () => {
  it("attaches no layout handler to the title without a tag", () => {
    act(() => {
      root.render(
        <CardDisclosure icon={ICON} title="Tasks" expanded={false} onPress={vi.fn()} testID="t" />,
      );
    });
    expect(titles.length).toBeGreaterThan(0);
    for (const props of titles) expect(props.onLayout).toBeUndefined();
  });

  it("measures the title when a tag is set", () => {
    act(() => {
      root.render(
        <CardDisclosure
          icon={ICON}
          title="System needs attention"
          expanded={false}
          onPress={vi.fn()}
          titleTag={TAG}
          testID="t"
        />,
      );
    });
    expect(titles.at(-1)?.onLayout).toEqual(expect.any(Function));
  });
});
