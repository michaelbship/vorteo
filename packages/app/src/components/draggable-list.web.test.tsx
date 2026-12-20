/**
 * @vitest-environment jsdom
 */
import React, { memo } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOptimisticReorder } from "./drag-reorder/use-optimistic-reorder";
import type { DraggableListDragHandleProps } from "./draggable-list.types";
import { DraggableList, type DraggableRenderItemInfo } from "./draggable-list.web";

interface Item {
  id: string;
}

const items: Item[] = [{ id: "one" }];

function keyExtractor(item: Item): string {
  return item.id;
}

function onDragEnd() {}

let root: Root | null = null;
let container: HTMLElement | null = null;
let rowRenderCount = 0;

const Row = memo(function Row({
  dragHandleProps: _dragHandleProps,
}: {
  dragHandleProps?: DraggableListDragHandleProps;
}) {
  rowRenderCount += 1;
  return <div>row</div>;
});

function renderRow(info: DraggableRenderItemInfo<Item>) {
  return <Row dragHandleProps={info.dragHandleProps} />;
}

function renderReplacementRow(info: DraggableRenderItemInfo<Item>) {
  return <Row dragHandleProps={info.dragHandleProps} />;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  rowRenderCount = 0;
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

describe("DraggableList web row stability", () => {
  it("keeps drag handle props stable when the render callback changes", () => {
    act(() => {
      root?.render(
        <DraggableList
          data={items}
          keyExtractor={keyExtractor}
          renderItem={renderRow}
          onDragEnd={onDragEnd}
          useDragHandle
        />,
      );
    });
    expect(rowRenderCount).toBe(1);

    act(() => {
      root?.render(
        <DraggableList
          data={items}
          keyExtractor={keyExtractor}
          renderItem={renderReplacementRow}
          onDragEnd={onDragEnd}
          useDragHandle
        />,
      );
    });

    expect(rowRenderCount).toBe(1);
  });
});

describe("press-and-hold pickup", () => {
  it("lifts after a stationary hold and leaves a touch swipe available to scroll", () => {
    vi.useFakeTimers();
    const onDragBegin = vi.fn();
    try {
      act(() => {
        root?.render(
          <DraggableList
            data={items}
            keyExtractor={keyExtractor}
            renderItem={renderRow}
            onDragEnd={onDragEnd}
            onDragBegin={onDragBegin}
            pickup="pressAndHold"
            scrollEnabled={false}
          />,
        );
      });
      const row = container!.querySelector('[aria-roledescription="sortable"]')!;
      const touch = (clientY: number): Touch => ({
        identifier: 1,
        target: row,
        clientX: 0,
        clientY,
        screenX: 0,
        screenY: clientY,
        pageX: 0,
        pageY: clientY,
        radiusX: 1,
        radiusY: 1,
        rotationAngle: 0,
        force: 1,
      });
      const dispatchTouch = (type: string, clientY: number) => {
        const contacts = [touch(clientY)];
        return row.dispatchEvent(
          new TouchEvent(type, {
            bubbles: true,
            cancelable: true,
            touches: type === "touchend" ? [] : contacts,
            changedTouches: contacts,
          }),
        );
      };
      act(() => {
        dispatchTouch("touchstart", 0);
        expect(dispatchTouch("touchmove", 9)).toBe(true);
        vi.advanceTimersByTime(350);
        dispatchTouch("touchend", 9);
      });
      expect(onDragBegin).not.toHaveBeenCalled();

      act(() => {
        row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
        vi.advanceTimersByTime(349);
      });
      expect(onDragBegin).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(1));
      expect(onDragBegin).toHaveBeenCalledOnce();
      expect(row.querySelector('[data-testid="sidebar-drag-lifted-card"]')).not.toBeNull();
      act(() => document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })));
      expect(row.querySelector('[data-testid="sidebar-drag-lifted-card"]')).toBeNull();
    } finally {
      try {
        // The sensor removes its document click listener on a timer after the drop.
        act(() => {
          vi.runOnlyPendingTimers();
        });
      } finally {
        vi.useRealTimers();
      }
    }

    const button = document.createElement("button");
    const onClick = vi.fn();
    button.addEventListener("click", onClick);
    container!.append(button);
    button.click();
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe("asynchronous drop handoff", () => {
  const original = [
    { id: "one", text: "One" },
    { id: "two", text: "Two" },
  ];
  let drop: (items: typeof original, movedKey: string) => void;
  function Harness({
    data,
    save,
  }: {
    data: typeof original;
    save: (items: typeof original) => void | Promise<unknown>;
  }) {
    const state = useOptimisticReorder(data, keyExtractor, save);
    drop = state.drop;
    return <div>{state.items.map((item) => item.text).join(",")}</div>;
  }
  function render(
    data: typeof original,
    save: (items: typeof original) => void | Promise<unknown>,
  ) {
    act(() => root?.render(<Harness data={data} save={save} />));
  }

  it("keeps the dropped order through unrelated renders and a response before props", async () => {
    let resolve!: () => void;
    const save = () =>
      new Promise<void>((done) => {
        resolve = done;
      });
    render(original, save);
    act(() => drop(original.toReversed(), "two"));
    expect(container?.textContent).toBe("Two,One");
    const refreshed = original.map((item) => ({ ...item, text: item.text + " updated" }));
    render(refreshed, save);
    expect(container?.textContent).toBe("Two updated,One updated");
    await act(async () => resolve());
    expect(container?.textContent).toBe("Two updated,One updated");
    render(refreshed.toReversed(), save);
    expect(container?.textContent).toBe("Two updated,One updated");
    // A later remote reorder must not be masked by the acknowledged preview.
    render(refreshed, save);
    expect(container?.textContent).toBe("One updated,Two updated");
  });

  it("rolls a rejected save back to current data", async () => {
    let reject!: (error: Error) => void;
    const save = () =>
      new Promise<void>((_, fail) => {
        reject = fail;
      });
    render(original, save);
    act(() => drop(original.toReversed(), "two"));
    expect(container?.textContent).toBe("Two,One");
    await act(async () => reject(new Error("Order conflict")));
    expect(container?.textContent).toBe("One,Two");
  });

  it("accepts remote membership changes while saving", async () => {
    let resolve!: () => void;
    const save = () =>
      new Promise<void>((done) => {
        resolve = done;
      });
    render(original, save);
    act(() => drop(original.toReversed(), "two"));
    render([original[0]!], save);
    expect(container?.textContent).toBe("One");
    await act(async () => resolve());
    expect(container?.textContent).toBe("One");
  });

  it("does not resurrect a row removed during the gesture", async () => {
    let resolve!: () => void;
    const save = () =>
      new Promise<void>((done) => {
        resolve = done;
      });
    render([original[0]!], save);
    act(() => drop(original.toReversed(), "two"));
    expect(container?.textContent).toBe("One");
    await act(async () => resolve());
  });

  it("does not preview rejected gestures or synchronous owners", () => {
    render(original, () => {});
    act(() => drop(original.toReversed(), "two"));
    expect(container?.textContent).toBe("One,Two");
  });
});
