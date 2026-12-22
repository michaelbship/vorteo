export type { SubagentRow } from "./select";
export {
  selectSubagentsForParent,
  useProviderSubagentsRefresh,
  useSubagentsForParent,
} from "./select";
export { useArchiveSubagent } from "./use-archive-subagent";
export { useDetachSubagent } from "./use-detach-subagent";
export { resolveCloseAgentTabPolicy, type CloseAgentTabPolicy } from "./close-tab-policy";
export { isWorkspaceRootAgent } from "./workspace-root-policy";
export {
  useArchiveFinishedSubagents,
  type ArchiveFinishedResult,
  type ArchiveFinishedStatus,
  type BulkArchiveMode,
  type UseArchiveFinishedSubagentsInput,
} from "./use-archive-finished";

export { resolveAgentPresentation, type AgentPresentation } from "./workspace-root-policy";

export { getAgentPresentationIndex } from "./workspace-root-policy";
export { useSubagentSheetTab } from "./sheet-tab";
