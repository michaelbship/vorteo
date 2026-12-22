import { useMemo, type ReactNode } from "react";
import { Plus } from "lucide-react-native";
import { withUnistyles } from "react-native-unistyles";
import { sidebarTrailingActionStyles } from "@/components/sidebar/trailing-actions";
import { useSidebarActionSize } from "@/components/sidebar/use-sidebar-action-size";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Theme } from "@/styles/theme";
import { NEW_FOLDER_LABEL, NEW_LABEL, NEW_THREAD_LABEL } from "./words";

const ThemedPlus = withUnistyles(Plus);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

export interface NewRequest {
  kind: "folder" | "thread";
  parentId: string | null;
}

interface NewButtonProps {
  parentId: string | null;
  onNew: (request: NewRequest) => void;
  testID?: string;
}

interface NewButtonHandlers {
  folder: () => void;
  thread: () => void;
}

export function newButtonHandlers({
  parentId,
  onNew,
}: Pick<NewButtonProps, "parentId" | "onNew">): NewButtonHandlers {
  return {
    folder() {
      onNew({ kind: "folder", parentId });
    },
    thread() {
      onNew({ kind: "thread", parentId });
    },
  };
}

export function NewButton({
  parentId,
  onNew,
  testID = `folder-sidebar-new-${parentId ?? "top"}`,
}: NewButtonProps): ReactNode {
  const actionSize = useSidebarActionSize();
  const handlers = useMemo(() => newButtonHandlers({ parentId, onNew }), [onNew, parentId]);
  return (
    <DropdownMenu compactMode="sheet">
      <DropdownMenuTrigger
        style={[sidebarTrailingActionStyles.kebab, actionSize]}
        accessibilityRole="button"
        accessibilityLabel={NEW_LABEL}
        testID={testID}
      >
        <ThemedPlus size={14} uniProps={mutedColorMapping} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" width={220} sheetTitle={NEW_LABEL}>
        <DropdownMenuItem onSelect={handlers.folder} testID={`${testID}-folder`}>
          {NEW_FOLDER_LABEL}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={handlers.thread} testID={`${testID}-thread`}>
          {NEW_THREAD_LABEL}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
