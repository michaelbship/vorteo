import { useLayoutSetting } from "@/layout-settings/use-layout-setting";
import type { DragPickup } from "../drag-reorder/pointer-activation";

export function useSidebarDragPickup(): DragPickup {
  return useLayoutSetting("rowDrag");
}
