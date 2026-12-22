import { forwardRef, type Ref } from "react";
import {
  ScrollView as NativeScrollView,
  FlatList as NativeFlatList,
  type ScrollViewProps,
  type FlatListProps,
} from "react-native";
import {
  BottomSheetScrollView as GorhomBottomSheetScrollView,
  BottomSheetFlatList as GorhomBottomSheetFlatList,
} from "@gorhom/bottom-sheet";
import {
  ScrollView as GestureScrollView,
  FlatList as GestureFlatList,
  type NativeViewGestureHandlerProps,
} from "react-native-gesture-handler";
import { isNative } from "@/constants/platform";
import { useIsInsideBottomSheet } from "./bottom-sheet-scope";

/**
 * The shared scrollers fade their content at an edge with more to scroll (web only; native has
 * no CSS mask). Pass `edgeFade={false}` only for code, diff and terminal surfaces, where a faded
 * line hurts reading and selection. See docs/design.md, "Scroll edges".
 */
export interface ScrollEdgeFadeProp {
  edgeFade?: boolean;
}
export type SharedScrollViewProps = ScrollViewProps & ScrollEdgeFadeProp;
export type SharedFlatListProps<Item> = FlatListProps<Item> & ScrollEdgeFadeProp;

/** Same names as the React Native types, so `useRef<ScrollView>` keeps working after the swap. */
export type ScrollView = NativeScrollView;
export type FlatList<Item = unknown> = NativeFlatList<Item>;

// Both libraries forward to the RN FlatList instance. Their published ref types
// disagree about getScrollResponder (Gorhom) and include the component function
// in the instance intersection (RNGH); keep that type discrepancy at this boundary.
const SheetFlatList = GorhomBottomSheetFlatList as unknown as typeof NativeFlatList;
const HorizontalFlatList = GestureFlatList as unknown as <Item>(
  props: FlatListProps<Item> & NativeViewGestureHandlerProps & { ref?: Ref<NativeFlatList<Item>> },
) => React.ReactElement;

/** The presentation owns gesture integration; callers keep the React Native API. */
export const ScrollView = forwardRef<NativeScrollView, SharedScrollViewProps>(
  function SharedScrollView({ edgeFade: _edgeFade, ...props }, ref) {
    const inSheet = useIsInsideBottomSheet();
    if (!inSheet) return <NativeScrollView {...props} ref={ref} />;
    if (props.horizontal) {
      return isNative ? (
        <GestureScrollView {...props} ref={ref} disallowInterruption />
      ) : (
        <NativeScrollView {...props} ref={ref} />
      );
    }
    return (
      <GorhomBottomSheetScrollView {...props} ref={ref}>
        {props.children}
      </GorhomBottomSheetScrollView>
    );
  },
);

function SheetAwareFlatList<Item>(
  { edgeFade: _edgeFade, ...props }: SharedFlatListProps<Item>,
  ref: Ref<NativeFlatList<Item>>,
) {
  const inSheet = useIsInsideBottomSheet();
  if (!inSheet) return <NativeFlatList {...props} ref={ref} />;
  if (props.horizontal) {
    return isNative ? (
      <HorizontalFlatList {...props} ref={ref} disallowInterruption />
    ) : (
      <NativeFlatList {...props} ref={ref} />
    );
  }
  return <SheetFlatList {...props} ref={ref} />;
}

// forwardRef erases the item generic. All three implementations expose the RN list methods.
export const FlatList = forwardRef(SheetAwareFlatList) as <Item>(
  props: SharedFlatListProps<Item> & { ref?: Ref<NativeFlatList<Item>> },
) => React.ReactElement;

/**
 * The sheet library's scrollers read its internal context and throw ("useBottomSheetInternal
 * cannot be used out of the BottomSheet") anywhere else. A caller can choose a sheet scroller
 * from a layout signal (pane width) that disagrees with the presentation (window form factor),
 * so outside a sheet these fall back to the plain React Native scroller instead of crashing.
 */
function withSheetScope<C>(Scroller: C, Fallback: unknown, name: string): C {
  const Inner = Scroller as unknown as React.ComponentType<Record<string, unknown>>;
  const Outside = Fallback as React.ComponentType<Record<string, unknown>>;
  const Guarded = forwardRef<unknown, Record<string, unknown>>(function SheetScopedScroller(
    { edgeFade: _edgeFade, ...props },
    ref,
  ) {
    const inSheet = useIsInsideBottomSheet();
    return inSheet ? <Inner {...props} ref={ref} /> : <Outside {...props} ref={ref} />;
  });
  Guarded.displayName = name;
  return Guarded as unknown as C;
}

/** Bottom sheet scrollers; on web they carry the shared edge fade (scroll-view.web.tsx). */
export const BottomSheetScrollView = withSheetScope(
  GorhomBottomSheetScrollView,
  NativeScrollView,
  "BottomSheetScrollView",
);
export const BottomSheetFlatList = withSheetScope(
  GorhomBottomSheetFlatList,
  NativeFlatList,
  "BottomSheetFlatList",
);
