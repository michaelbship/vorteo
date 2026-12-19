import type { ReactNode } from "react";
import type { SidebarStructure } from "@/folders-view/model/structure";

interface SidebarListSwitchProps {
  structure: SidebarStructure;
  today: ReactNode;
  folders: ReactNode;
  loading: ReactNode;
}

export function SidebarListSwitch(props: SidebarListSwitchProps): ReactNode {
  if (props.structure === "folders") return props.folders;
  if (props.structure === "loading") return props.loading;
  return props.today;
}
