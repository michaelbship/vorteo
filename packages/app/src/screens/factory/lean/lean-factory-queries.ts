import { callPluginRpc } from "@getpaseo/plugin/client/host";
import { useFetchQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import {
  factoryLeanActivityList,
  factoryLeanConfigRead,
  factoryLeanStatus,
  factoryLeanView,
} from "../../../../../../plugins/factory/shared/lean";
import { boundedFactoryRead } from "../factory-reads";
import type { FactoryInvoke } from "../queue";

interface LeanReadScope {
  serverId: string;
  projectId: string;
  invoke: FactoryInvoke | undefined;
  enabled: boolean;
}

export function useIsLeanFactory(serverId: string, mode: string | undefined) {
  const supported = useHostFeature(serverId, "factoryLean");
  return supported && mode === "lean";
}

// The sidebar and overview share project-scoped reads. Only visible surfaces poll.
export function useLeanFactoryReads({
  serverId,
  projectId,
  invoke,
  enabled,
  polling,
}: LeanReadScope & { polling: boolean }) {
  const readable = enabled && !!invoke;
  const common = {
    dataShape: "value" as const,
    staleTimeMs: 30_000,
    enabled: readable,
    refetchInterval: readable && polling ? 60_000 : (false as const),
    retry: false as const,
  };
  const status = useFetchQuery({
    ...common,
    queryKey: ["factoryLeanStatus", serverId, projectId],
    queryFn: () =>
      boundedFactoryRead(() => callPluginRpc(factoryLeanStatus, invoke!, { projectId })),
  });
  const view = useFetchQuery({
    ...common,
    queryKey: ["factoryLeanView", serverId, projectId],
    queryFn: () => boundedFactoryRead(() => callPluginRpc(factoryLeanView, invoke!, { projectId })),
  });
  return { status, view };
}

export function useLeanActivity({ serverId, projectId, invoke, enabled }: LeanReadScope) {
  return useFetchQuery({
    dataShape: "value",
    queryKey: ["factoryLeanActivity", serverId, projectId],
    staleTimeMs: 30_000,
    enabled: enabled && !!invoke,
    refetchInterval: enabled && invoke ? 60_000 : false,
    retry: false,
    queryFn: () =>
      boundedFactoryRead(() =>
        callPluginRpc(factoryLeanActivityList, invoke!, { projectId, limit: 20 }),
      ),
  });
}

export function useLeanConfig({ serverId, projectId, invoke, enabled }: LeanReadScope) {
  return useFetchQuery({
    dataShape: "value",
    queryKey: ["factoryLeanConfig", serverId, projectId],
    staleTimeMs: 30_000,
    enabled: enabled && !!invoke,
    retry: false,
    queryFn: () =>
      boundedFactoryRead(() => callPluginRpc(factoryLeanConfigRead, invoke!, { projectId })),
  });
}
