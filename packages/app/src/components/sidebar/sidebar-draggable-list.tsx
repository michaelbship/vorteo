import { DraggableList } from "../draggable-list";
import type { DraggableListProps, DraggableTreePlacement } from "../draggable-list.types";
import { useSidebarDragPickup } from "./use-sidebar-drag-pickup";

export function SidebarDraggableList<T, P extends DraggableTreePlacement>(
  props: DraggableListProps<T, P>,
) {
  const pickup = useSidebarDragPickup();
  return <DraggableList {...props} pickup={pickup} />;
}
