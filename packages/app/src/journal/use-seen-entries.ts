import { useSeenIds } from "@/hooks/use-seen-ids";
import { journalSeenKey } from "./seen-state";

export function useSeenEntries(serverId: string, agentId: string) {
  return useSeenIds(journalSeenKey(serverId, agentId));
}
