import { createContext, useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { findNodeHandle, View, type LayoutChangeEvent } from "react-native";
import { useStableEvent } from "@/hooks/use-stable-event";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import type { Point } from "./native-range";

interface Registry {
  register: (id: string, tag: number, clip: () => number | null) => () => void;
  begin: (tag: number, point: Point) => void;
}

export const TextRegistry = createContext<Registry | null>(null);
export const PreviewHeight = createContext<number | null>(null);
export const SelectionRow = createContext<string | null>(null);

// Keep system selection available on web, in other screens and on binaries
// without the thread layout module. A registered body owns its long press.
export function useSystemTextSelection() {
  const registry = useContext(TextRegistry);
  const row = useContext(SelectionRow);
  return !registry || !row;
}

// Wrap only actual prose and output. Headers, buttons and attachments never
// enter the list of native views the selection bridge can read.
export function SelectionBody({ children }: { children: ReactNode }) {
  const registry = useContext(TextRegistry);
  const row = useContext(SelectionRow);
  if (!registry || !row) return children;
  return (
    <RegisteredBody registry={registry} row={row}>
      {children}
    </RegisteredBody>
  );
}

function RegisteredBody({
  children,
  registry,
  row,
}: {
  children: ReactNode;
  registry: Registry;
  row: string;
}) {
  const ref = useRef<View>(null);
  const previewHeight = useContext(PreviewHeight);
  const top = useRef(0);
  const measure = useStableEvent((event: LayoutChangeEvent) => {
    top.current = event.nativeEvent.layout.y;
  });
  const clip = useStableEvent(() =>
    previewHeight === null ? null : Math.max(0, previewHeight - top.current),
  );
  useLayoutEffect(() => {
    const tag = findNodeHandle(ref.current);
    if (tag !== null) return registry.register(row, tag, clip);
  }, [clip, registry, row]);
  const hold = useMemo(
    () =>
      Gesture.LongPress()
        .minDuration(350)
        .maxDistance(10)
        .runOnJS(true)
        .onStart(({ x, y }) => {
          const tag = findNodeHandle(ref.current);
          if (tag !== null) registry.begin(tag, { x, y });
        }),
    [registry],
  );
  return (
    <GestureDetector gesture={hold}>
      <View ref={ref} collapsable={false} onLayout={measure}>
        {children}
      </View>
    </GestureDetector>
  );
}
