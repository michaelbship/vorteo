import { useEffect, useState } from "react";
import type { NodeSummary } from "@getpaseo/protocol/nodes";
import { useHostRuntimeClient } from "@/runtime/host-runtime";

/** Lists linked Execution Nodes for the active host; fails softly to an empty list when offline. */
export function useExecutionNodes(serverId: string | null | undefined): readonly NodeSummary[] {
  const client = useHostRuntimeClient(serverId ?? "");
  const [nodes, setNodes] = useState<readonly NodeSummary[]>([]);

  useEffect(() => {
    if (!client || !serverId || typeof client.listNodes !== "function") {
      setNodes([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const list = await client.listNodes();
        if (!cancelled && Array.isArray(list)) setNodes(list);
      } catch {
        if (!cancelled) setNodes([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, serverId]);

  return nodes;
}
