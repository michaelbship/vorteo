import type { SidebarAuthorityAnswer } from "@/folders-view/model/structure";
import type { DaemonServerInfo } from "@/stores/session-store";

interface SidebarAuthorityIds {
  discovered: string | undefined;
  remembered: string | undefined;
  registered: readonly string[];
}

export function resolveSidebarAuthorityId({
  discovered,
  remembered,
  registered,
}: SidebarAuthorityIds): string | undefined {
  if (discovered !== undefined) return discovered;
  if (remembered !== undefined && registered.includes(remembered)) return remembered;
  return registered.length === 1 ? registered[0] : undefined;
}
interface SidebarAnswerInput {
  noHost: boolean;
  serverInfo: Pick<DaemonServerInfo, "features"> | null | undefined;
  connectionFailed: boolean;
}

export function resolveSidebarAuthorityAnswer({
  noHost,
  serverInfo,
  connectionFailed,
}: SidebarAnswerInput): SidebarAuthorityAnswer {
  if (noHost) return { kind: "none" };
  if (serverInfo) return { kind: "answered", features: serverInfo.features };
  return connectionFailed ? { kind: "unreachable" } : { kind: "waiting" };
}
