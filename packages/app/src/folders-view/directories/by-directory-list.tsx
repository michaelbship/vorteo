import { useMemo, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { sidebarContainerRowStyles } from "@/components/sidebar/container-row";
import { sidebarIndentStyle } from "@/components/sidebar/indent";
import {
  useThreadOrder,
  type OrderedThread,
  type ThreadOrder,
} from "@/components/sidebar/thread-order";
import { useDirectoryDemand } from "@/hooks/use-directory-demand";
import { useHosts } from "@/runtime/host-runtime";

import { daemonSections, type DirectoryNode } from "./by-directory";
import { useDirectories } from "./use-directories";
import { DIRECTORY_KIND_LABELS, threadCount } from "./words";

interface DirectoryThread {
  serverId: string;
  agentId: string;
}

type RenderThread = (thread: DirectoryThread) => ReactNode;

function orderedRow(agentId: string): OrderedThread["row"] {
  return { agentId, enteredAt: null };
}

interface DirectoryBranchProps {
  node: DirectoryNode;
  depth: number;
  /** The threads drawn and counted here, as today's sidebar lists them. */
  listed: ReadonlySet<string>;
  /** The thread-order setting; without it threads keep the order given. */
  threadOrder: ThreadOrder | undefined;
  renderThread: RenderThread;
}

function DirectoryBranch({ node, depth, listed, threadOrder, renderThread }: DirectoryBranchProps) {
  const drawn = node.threadIds.filter((id) => listed.has(id));
  if (threadOrder) {
    drawn.sort((left, right) => threadOrder({ row: orderedRow(left) }, { row: orderedRow(right) }));
  }
  return (
    <View>
      <View style={[sidebarContainerRowStyles.row, sidebarIndentStyle(depth)]}>
        <View style={sidebarContainerRowStyles.main}>
          <Text style={sidebarContainerRowStyles.title}>{node.name}</Text>
          <Text style={styles.metadata}>{DIRECTORY_KIND_LABELS[node.kind]}</Text>
          <Text style={styles.metadata}>{threadCount(drawn.length)}</Text>
        </View>
      </View>
      {drawn.map((agentId) => (
        <View key={agentId} style={sidebarIndentStyle(depth + 1)}>
          {renderThread({ serverId: node.serverId, agentId })}
        </View>
      ))}
      {node.children.map((child) => (
        <DirectoryBranch
          key={child.key}
          node={child}
          depth={depth + 1}
          listed={listed}
          threadOrder={threadOrder}
          renderThread={renderThread}
        />
      ))}
    </View>
  );
}

interface DaemonDirectoriesProps {
  serverId: string;
  label: string | null;
  renderThread: RenderThread;
}

function DaemonDirectories({ serverId, label, renderThread }: DaemonDirectoriesProps) {
  // The list asks for each daemon's directory itself, so a cold mount fills in.
  useDirectoryDemand(serverId);
  const { nodes, listed } = useDirectories(serverId);
  const threads = useMemo(
    () => Array.from(listed, (agentId) => ({ serverId, row: orderedRow(agentId) })),
    [listed, serverId],
  );
  const threadOrder = useThreadOrder(threads);
  return (
    <View>
      {label !== null && <Text style={styles.daemon}>{label}</Text>}
      {nodes.map((node) => (
        <DirectoryBranch
          key={node.key}
          node={node}
          depth={0}
          listed={listed}
          threadOrder={threadOrder}
          renderThread={renderThread}
        />
      ))}
    </View>
  );
}

interface ByDirectoryListProps {
  serverIds: readonly string[];
  renderThread: RenderThread;
}

export function ByDirectoryList({ serverIds, renderThread }: ByDirectoryListProps) {
  const hosts = useHosts();
  const labels = new Map(hosts.map((host) => [host.serverId, host.label]));
  return daemonSections(serverIds, labels).map(({ serverId, label }) => (
    <DaemonDirectories
      key={serverId}
      serverId={serverId}
      label={label}
      renderThread={renderThread}
    />
  ));
}

const styles = StyleSheet.create((theme) => ({
  daemon: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[2],
    paddingTop: theme.spacing[2],
  },
  metadata: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
