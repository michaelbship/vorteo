import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import type { RefObject } from "react";
import { View } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { QueueEditMediaInput } from "@/message-queue/edit-media-input.web";
import type { PickedImageAttachmentInput } from "@/hooks/image-attachment-picker";
import { useDropListeners } from "./use-drop-listeners";
import type { FileDropSink } from "./types";

function createFakeSharedValue<T>(initial: T): SharedValue<T> {
  return { value: initial } as unknown as SharedValue<T>;
}

function createImageDataTransfer(name: string): DataTransfer {
  const transfer = new DataTransfer();
  transfer.items.add(new File(["png-bytes"], name, { type: "image/png" }));
  return transfer;
}

let currentSink: FileDropSink | null = null;
function getActiveSink(): FileDropSink | null {
  return currentSink;
}

function Harness({
  isDragging,
  suppressed,
  hasSink,
  onQueueAdd,
  onQueueError,
}: {
  isDragging: SharedValue<boolean>;
  suppressed: SharedValue<boolean>;
  hasSink: SharedValue<boolean>;
  onQueueAdd: (images: PickedImageAttachmentInput[]) => void;
  onQueueError: (message: string) => void;
}) {
  const containerRef = useDropListeners({
    isDragging,
    suppressed,
    hasSink,
    getSink: getActiveSink,
    disabled: false,
  });
  return (
    <View ref={containerRef as unknown as RefObject<View>} testID="outer-drop-zone">
      <QueueEditMediaInput add={onQueueAdd} disabled={false} onError={onQueueError}>
        <View testID="queue-edit-target" />
      </QueueEditMediaInput>
    </View>
  );
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  currentSink = null;
  root?.unmount();
  root = null;
  container?.remove();
  container = null;
});

describe("useDropListeners with nested QueueEditMediaInput", () => {
  it("clears drag state when media is dropped onto QueueEditMediaInput without leaking to the outer sink", async () => {
    const isDragging = createFakeSharedValue(false);
    const suppressed = createFakeSharedValue(false);
    const hasSink = createFakeSharedValue(true);
    const onOuterGenericFiles = vi.fn();
    const onQueueAdd = vi.fn();
    const onQueueError = vi.fn();
    currentSink = { onGenericFiles: onOuterGenericFiles };

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    flushSync(() => {
      root!.render(
        <Harness
          isDragging={isDragging}
          suppressed={suppressed}
          hasSink={hasSink}
          onQueueAdd={onQueueAdd}
          onQueueError={onQueueError}
        />,
      );
    });

    // Wait one microtask for setupDesktopDragDrop() to resolve and attach DOM listeners.
    await Promise.resolve();
    await Promise.resolve();

    const queueTarget = container.querySelector('[data-testid="queue-edit-target"]') as HTMLElement;
    expect(queueTarget).not.toBeNull();

    const enterTransfer = createImageDataTransfer("shot.png");
    queueTarget.dispatchEvent(
      new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: enterTransfer }),
    );
    expect(isDragging.value).toBe(true);

    const overTransfer = createImageDataTransfer("shot.png");
    queueTarget.dispatchEvent(
      new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: overTransfer }),
    );
    expect(isDragging.value).toBe(true);

    const dropTransfer = createImageDataTransfer("shot.png");
    queueTarget.dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dropTransfer }),
    );

    expect(isDragging.value).toBe(false);
    expect(onQueueAdd).toHaveBeenCalledTimes(1);
    expect(onQueueAdd.mock.calls[0]?.[0]).toHaveLength(1);
    expect(onQueueError).not.toHaveBeenCalled();
    expect(onOuterGenericFiles).not.toHaveBeenCalled();
  });

  it("still delivers drops directly on the outer zone and clears drag state on dragend", async () => {
    const isDragging = createFakeSharedValue(false);
    const suppressed = createFakeSharedValue(false);
    const hasSink = createFakeSharedValue(true);
    const onOuterGenericFiles = vi.fn();
    const onQueueAdd = vi.fn();
    const onQueueError = vi.fn();
    currentSink = { onGenericFiles: onOuterGenericFiles };

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    flushSync(() => {
      root!.render(
        <Harness
          isDragging={isDragging}
          suppressed={suppressed}
          hasSink={hasSink}
          onQueueAdd={onQueueAdd}
          onQueueError={onQueueError}
        />,
      );
    });

    await Promise.resolve();
    await Promise.resolve();

    const outerZone = container.querySelector('[data-testid="outer-drop-zone"]') as HTMLElement;
    expect(outerZone).not.toBeNull();

    // Drag enter followed by window dragend clears the overlay.
    outerZone.dispatchEvent(
      new DragEvent("dragenter", {
        bubbles: true,
        cancelable: true,
        dataTransfer: createImageDataTransfer("cancelled.png"),
      }),
    );
    expect(isDragging.value).toBe(true);
    window.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
    expect(isDragging.value).toBe(false);

    // Direct drop on outer zone routes to the outer sink and clears drag state.
    outerZone.dispatchEvent(
      new DragEvent("dragenter", {
        bubbles: true,
        cancelable: true,
        dataTransfer: createImageDataTransfer("direct.png"),
      }),
    );
    expect(isDragging.value).toBe(true);
    outerZone.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: createImageDataTransfer("direct.png"),
      }),
    );
    expect(isDragging.value).toBe(false);
    expect(onOuterGenericFiles).toHaveBeenCalledTimes(1);
    expect(onQueueAdd).not.toHaveBeenCalled();
  });
});
