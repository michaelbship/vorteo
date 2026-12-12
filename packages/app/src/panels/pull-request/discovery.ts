import { useIsMobilePanelActive } from "@/mobile-panels/provider";
import { shouldDiscoverPullRequest } from "./activity";
import { useCheckoutPrStatusQuery } from "@/git/use-pr-status-query";
import { getPullRequestIdentity } from "./state";
/** Workspace discovery remains independent from whether an ordinary PR tab exists. */
export function useWorkspacePullRequestDiscovery(input: {
  workspaceKey: string | null;
  serverId: string;
  cwd: string | null;
  workspaceActive: boolean;
  isGit: boolean;
  layoutMode: "compact" | "single-pane" | "split-panes";
  explorerOpen: boolean;
}): boolean {
  const settledExplorerActive = useIsMobilePanelActive("file-explorer");
  const enabled = shouldDiscoverPullRequest({
    workspaceActive: input.workspaceActive,
    isGit: input.isGit,
    splitLayout: input.layoutMode === "split-panes",
    explorerActive: input.layoutMode === "compact" ? settledExplorerActive : input.explorerOpen,
  });
  return useHasPullRequest({ serverId: input.serverId, cwd: input.cwd, enabled });
}

/**
 * Whether this workspace's branch has a pull request.
 */
export function useHasPullRequest(input: {
  serverId: string;
  cwd: string | null;
  enabled: boolean;
}): boolean {
  const status = useCheckoutPrStatusQuery({
    serverId: input.serverId,
    cwd: input.cwd || "",
    enabled: input.enabled,
  }).status;
  return getPullRequestIdentity(status) !== null;
}
