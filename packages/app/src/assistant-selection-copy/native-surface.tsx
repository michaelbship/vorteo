import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  View,
  findNodeHandle,
  type LayoutChangeEvent,
  type AccessibilityActionEvent,
} from "react-native";
import { GestureDetector, Gesture } from "react-native-gesture-handler";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { requireOptionalNativeModule } from "expo-modules-core";
import { setStringAsync } from "expo-clipboard";
import { isNative } from "@/constants/platform";
import { useStableEvent } from "@/hooks/use-stable-event";
import { useBlockMobilePanelOpenGestures } from "@/mobile-panels/provider";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { Button } from "@/components/ui/button";
import { TextRegistry } from "./selection-body";
import {
  type Body,
  type Cursor,
  type Point,
  type NativeRange,
  visibleBody,
  adjustRange,
  nearestCursor,
  wordAt,
  orderedRange,
  rangeGeometry,
  copyRange,
} from "./native-range";

interface Measurement extends Point, Omit<Body, "key"> {
  tag: number;
}
interface LayoutModule {
  measure: (root: number, tags: number[]) => Promise<Measurement[]>;
}
const layout = isNative ? requireOptionalNativeModule<LayoutModule>("PaseoTextLayout") : null;

export interface SelectionController {
  clear: () => void;
  refresh: () => void;
  selecting: boolean;
}

interface Props {
  agentId: string;
  children: ReactNode;
  controller: RefObject<SelectionController | null>;
  // The native list is inverted, newest row first.
  live: readonly { id: string }[];
  history: readonly { id: string }[];
  scrollBy: (distance: number) => void;
}

// Older native builds keep their existing single-view platform selection.
export function NativeSelectionSurface(props: Props) {
  return layout ? <SelectableThread key={props.agentId} {...props} /> : props.children;
}

interface Registration {
  key: string;
  clip: () => number | null;
}

interface Session {
  bodies: Map<string, Body>;
  order: string[];
  range: NativeRange;
}
type Handle = keyof NativeRange;
interface Drag {
  handle: Handle;
  origin: Point;
  location: Point;
  fixed: Cursor;
}

function measuredSession(
  previous: Session | null,
  visible: Measurement[],
  registered: Map<number, Registration>,
  newestFirst: { id: string }[],
  initial?: { tag: number; point: Point },
): Session | null {
  const bodies = new Map<string, Body>();
  // A cell can disappear while a handle scrolls. Keep its text until dismissal
  // and drop old coordinates before painting the next frame.
  for (const [key, body] of previous?.bodies ?? []) bodies.set(key, { ...body, lines: [] });
  let range = previous?.range;
  for (const view of visible) {
    const registration = registered.get(view.tag);
    if (!registration) continue;
    const { key } = registration;
    const body = visibleBody(key, view, registration.clip(), previous?.bodies.get(key));
    if (!body) continue;
    bodies.set(key, body);
    if (view.tag === initial?.tag) {
      const cursor = nearestCursor([body], {
        x: view.x + initial.point.x,
        y: view.y + initial.point.y,
      });
      if (!cursor) return null;
      range = wordAt(cursor, body.text) ?? undefined;
    }
  }
  if (!range) return null;
  const order = bodyOrder(bodies, newestFirst);
  if (!order.includes(range.start.key) || !order.includes(range.end.key)) return null;
  return { bodies, order, range };
}

function bodyOrder(bodies: Map<string, Body>, newestFirst: { id: string }[]) {
  const byRow = new Map<string, string[]>();
  for (const key of bodies.keys()) {
    const [id, index] = JSON.parse(key) as [string, number];
    const group = byRow.get(id) ?? [];
    group[index] = key;
    byRow.set(id, group);
  }
  return newestFirst.toReversed().flatMap((row) => byRow.get(row.id) ?? []);
}

function SelectableThread({ children, controller, live, history, scrollBy }: Props) {
  const { t } = useTranslation();
  const active = useRetainedPanelActive();
  const root = useRef<View>(null);
  const height = useRef(0);
  const registered = useRef(new Map<number, Registration>());
  const slots = useRef(new Map<string, Set<number>>());
  const current = useRef<Session | null>(null);
  const [selection, setSelection] = useState<Session | null>(null);
  const drag = useRef<Drag | null>(null);
  const version = useRef(0);
  const measuring = useRef<number | null>(null);
  const pending = useRef(false);
  const frame = useRef<number | null>(null);
  useBlockMobilePanelOpenGestures(!!selection && active);

  const finish = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    drag.current = null;
  }, []);
  const clear = useCallback(() => {
    finish();
    version.current++;
    pending.current = false;
    current.current = null;
    setSelection(null);
  }, [finish]);

  const update = useStableEvent((session: Session) => {
    const gesture = drag.current;
    if (gesture) {
      const cursor = nearestCursor([...session.bodies.values()], gesture.location);
      if (cursor && (cursor.key !== gesture.fixed.key || cursor.offset !== gesture.fixed.offset)) {
        session.range = orderedRange(session.order, gesture.fixed, cursor);
      }
    }
    current.current = session;
    setSelection({ ...session });
  });

  const measure = useStableEvent(async (initial?: { tag: number; point: Point }): Promise<void> => {
    const rootTag = findNodeHandle(root.current);
    if (rootTag === null || !active || !layout || (!initial && !current.current)) return;
    if (measuring.current === version.current) {
      pending.current = true;
      return;
    }
    const request = version.current;
    measuring.current = request;
    try {
      const snapshot = new Map(registered.current);
      const visible = await layout.measure(rootTag, [...snapshot.keys()]);
      if (request !== version.current) return;
      const session = measuredSession(
        current.current,
        visible.filter(({ tag }) => snapshot.get(tag) === registered.current.get(tag)),
        snapshot,
        [...live, ...history],
        initial,
      );
      if (session) update(session);
      else clear();
    } catch {
      // A view can detach while the UI-thread measurement is queued.
      if (request === version.current) clear();
    } finally {
      if (measuring.current === request) {
        measuring.current = null;
        if (pending.current && version.current === request) {
          pending.current = false;
          void measure();
        }
      }
    }
  });

  const registry = useMemo(
    () => ({
      register: (id: string, tag: number, clip: Registration["clip"]) => {
        // Keep sibling slots stable when a tool body unmounts and returns.
        const occupied = slots.current.get(id) ?? new Set<number>();
        let slot = 0;
        while (occupied.has(slot)) slot++;
        occupied.add(slot);
        slots.current.set(id, occupied);
        registered.current.set(tag, { key: JSON.stringify([id, slot]), clip });
        if (current.current) void measure();
        return () => {
          registered.current.delete(tag);
          occupied.delete(slot);
          if (!occupied.size) slots.current.delete(id);
          if (current.current) void measure();
        };
      },
      begin: (tag: number, point: Point) => {
        clear();
        void measure({ tag, point });
      },
    }),
    [clear, measure],
  );

  useEffect(() => {
    const generation = version;
    controller.current = {
      clear,
      refresh: () => {
        if (current.current) void measure();
      },
      get selecting() {
        return !!current.current;
      },
    };
    return () => {
      generation.current++;
      controller.current = null;
      finish();
    };
  }, [clear, controller, finish, measure]);
  useEffect(() => {
    if (!active) clear();
    else if (current.current) void measure();
  }, [active, clear, history, live, measure]);

  const scrollEdge = useStableEvent((): void => {
    frame.current = null;
    if (!drag.current) return;
    const y = drag.current.location.y;
    const distance = y < 36 ? y - 36 : Math.max(0, y - height.current + 36);
    if (!distance) return;
    scrollBy(Math.sign(distance) * Math.min(12, 2 + Math.abs(distance) * 0.24));
    frame.current = requestAnimationFrame(scrollEdge);
  });
  const begin = useStableEvent((handle: Handle, origin: Point) => {
    const session = current.current;
    if (session)
      drag.current = {
        handle,
        origin,
        location: origin,
        fixed: session.range[handle === "start" ? "end" : "start"],
      };
  });
  const move = useStableEvent((dx: number, dy: number) => {
    const state = drag.current;
    if (!state || !current.current) return;
    state.location = { x: state.origin.x + dx, y: state.origin.y + dy };
    update({ ...current.current });
    if (frame.current === null) frame.current = requestAnimationFrame(scrollEdge);
  });

  const rows = selection?.order.map((key) => selection.bodies.get(key)!) ?? [];
  const geometry = selection && rangeGeometry(rows, selection.range);
  const adjust = useStableEvent((side: Handle, step: 1 | -1) => {
    if (selection) update({ ...selection, range: adjustRange(rows, selection.range, side, step) });
  });
  const onLayout = useStableEvent((event: LayoutChangeEvent) => {
    height.current = event.nativeEvent.layout.height;
    controller.current?.refresh();
  });
  const copy = useStableEvent(async () => {
    if (!selection) return;
    const text = copyRange(rows, selection.range);
    const request = version.current;
    if (text && (await setStringAsync(text)) && version.current === request) clear();
  });
  return (
    <TextRegistry value={registry}>
      <View ref={root} collapsable={false} style={styles.surface} onLayout={onLayout}>
        <View style={styles.list} onTouchStart={clear}>
          {children}
        </View>
        {geometry && (
          <>
            {geometry.boxes.map(({ key, ...box }) => (
              <View key={key} pointerEvents="none" style={[styles.highlight, box]} />
            ))}
            {(["start", "end"] as const).map((handle) => {
              const point =
                geometry.handles[handle] ??
                (drag.current?.handle === handle ? drag.current.location : null);
              return point ? (
                <SelectionHandle
                  key={handle}
                  handle={handle}
                  point={point}
                  adjust={adjust}
                  begin={begin}
                  move={move}
                  finish={finish}
                />
              ) : null;
            })}
            <View
              style={[
                styles.actions,
                (geometry.handles.start?.y ?? 0) < 68 ? styles.bottom : styles.top,
              ]}
            >
              <Button onPress={copy}>{t("common.actions.copy")}</Button>
              <Button variant="ghost" onPress={clear}>
                {t("common.actions.close")}
              </Button>
            </View>
          </>
        )}
      </View>
    </TextRegistry>
  );
}

const adjustments = [{ name: "increment" }, { name: "decrement" }] as const;

function SelectionHandle({
  handle,
  point,
  begin,
  move,
  finish,
  adjust,
}: {
  adjust: (side: Handle, step: 1 | -1) => void;
  handle: Handle;
  point: Point;
  begin: (handle: Handle, point: Point) => void;
  move: (dx: number, dy: number) => void;
  finish: () => void;
}) {
  const { t } = useTranslation();
  const onAction = useStableEvent((event: AccessibilityActionEvent) => {
    const action = event.nativeEvent.actionName;
    if (action === "increment" || action === "decrement")
      adjust(handle, action === "increment" ? 1 : -1);
  });
  const start = useStableEvent(() => begin(handle, point));
  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .runOnJS(true)
        .minDistance(0)
        .maxPointers(1)
        .onStart(start)
        .onUpdate((event) => move(event.translationX, event.translationY))
        .onFinalize(finish),
    [finish, move, start],
  );
  return (
    <GestureDetector gesture={gesture}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityActions={adjustments}
        onAccessibilityAction={onAction}
        accessibilityLabel={
          handle === "start"
            ? t("message.actions.selectionStart")
            : t("message.actions.selectionEnd")
        }
        style={[
          styles.handle,
          { left: point.x - 22, top: point.y - (handle === "start" ? 29 : 15) },
        ]}
      >
        <View style={styles.dot} />
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create((theme) => ({
  surface: { flex: 1, overflow: "hidden" },
  list: { flex: 1 },
  highlight: { position: "absolute", backgroundColor: theme.colors.accent, opacity: 0.26 },
  handle: {
    position: "absolute",
    width: 44,
    height: 44,
    justifyContent: "center",
    alignItems: "center",
  },
  dot: { width: 14, height: 14, borderRadius: 7, backgroundColor: theme.colors.accent },
  actions: {
    position: "absolute",
    alignSelf: "center",
    flexDirection: "row",
    backgroundColor: theme.colors.popover,
    padding: theme.spacing[1],
    borderRadius: theme.borderRadius.lg,
    borderColor: theme.appearance ? theme.colors.popoverBorder : theme.colors.border,
    borderWidth: 1,
  },
  top: { top: theme.spacing[2] },
  bottom: { bottom: theme.spacing[2] },
}));
