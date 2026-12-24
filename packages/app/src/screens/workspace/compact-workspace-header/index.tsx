import { useMemo, type ReactNode } from "react";
import { CompactHeader } from "@/components/headers/compact-header";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { OpenTabTitle } from "./open-tab-title";
import { WorkspaceHeaderProjectRow } from "@/screens/workspace/workspace-header-project-row";

export { MobileWorkspaceTabSwitcher } from "./tab-switcher";

interface CompactWorkspaceHeaderProps {
  serverId: string;
  workspaceId: string;
  /** The tab on screen, which titles the header. Null while there is none. */
  activeTab: WorkspaceTabDescriptor | null;
  isLoading: boolean;
  title: string;
  subtitle: string;
  isSubtitleDistinct: boolean;
  /** Tab switcher and workspace menu. */
  children: ReactNode;
}

/**
 * The compact header with the workspace's project row and controls. It names what is open, with
 * the workspace on the line under it: a phone has no tab strip to show the thread's title.
 */
export function CompactWorkspaceHeader({
  isLoading,
  title,
  subtitle,
  isSubtitleDistinct,
  children,
  serverId,
  workspaceId,
  activeTab,
}: CompactWorkspaceHeaderProps) {
  const workspaceName = activeTab ? title : undefined;
  const projectRow = useMemo(
    () => (
      <WorkspaceHeaderProjectRow
        workspaceName={workspaceName}
        subtitle={subtitle}
        isSubtitleDistinct={isSubtitleDistinct}
        serverId={serverId}
      />
    ),
    [workspaceName, subtitle, isSubtitleDistinct, serverId],
  );

  const titleLine = useMemo(
    () =>
      activeTab ? (
        <OpenTabTitle tab={activeTab} serverId={serverId} workspaceId={workspaceId} />
      ) : null,
    [activeTab, serverId, workspaceId],
  );

  return (
    <CompactHeader
      navigation="menu"
      title={title}
      titleTestID="workspace-header-title"
      titleLine={titleLine}
      subtitle={projectRow}
      loading={isLoading}
      actions={children}
    />
  );
}
