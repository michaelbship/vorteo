import { type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { sidebarContainerRowStyles } from "@/components/sidebar/container-row";
import { sidebarIndentStyle } from "@/components/sidebar/indent";

import type { DirectoryNode } from "./by-directory";
import { useDirectories } from "./use-directories";
import { DIRECTORY_KIND_LABELS, threadCount } from "./words";

interface DirectoryThread {
  serverId: string;
  agentId: string;
}

type RenderThread = (thread: DirectoryThread) => ReactNode;

function DirectoryBranch({
  node,
  depth,
  renderThread,
}: {
  node: DirectoryNode;
  depth: number;
  renderThread: RenderThread;
}) {
  return (
    <View>
      <View style={[sidebarContainerRowStyles.row, sidebarIndentStyle(depth)]}>
        <View style={sidebarContainerRowStyles.main}>
          <Text style={sidebarContainerRowStyles.title}>{node.name}</Text>
          <Text style={styles.metadata}>{DIRECTORY_KIND_LABELS[node.kind]}</Text>
          <Text style={styles.metadata}>{threadCount(node.threadIds.length)}</Text>
        </View>
      </View>
      {node.threadIds.map((agentId) => (
        <View key={agentId} style={sidebarIndentStyle(depth + 1)}>
          {renderThread({ serverId: node.serverId, agentId })}
        </View>
      ))}
      {node.children.map((child) => (
        <DirectoryBranch
          key={child.key}
          node={child}
          depth={depth + 1}
          renderThread={renderThread}
        />
      ))}
    </View>
  );
}

function DaemonDirectories({
  serverId,
  renderThread,
}: {
  serverId: string;
  renderThread: RenderThread;
}) {
  const { nodes } = useDirectories(serverId);
  return nodes.map((node) => (
    <DirectoryBranch key={node.key} node={node} depth={0} renderThread={renderThread} />
  ));
}

export function ByDirectoryList({
  serverIds,
  renderThread,
}: {
  serverIds: readonly string[];
  renderThread: RenderThread;
}) {
  return serverIds.map((serverId) => (
    <DaemonDirectories key={serverId} serverId={serverId} renderThread={renderThread} />
  ));
}

const styles = StyleSheet.create((theme) => ({
  metadata: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
