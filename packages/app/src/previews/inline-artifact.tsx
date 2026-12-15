import type { PreviewGallery, PreviewVersion } from "@getpaseo/protocol/previews";
import { ExternalLink, Maximize2 } from "lucide-react-native";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useReportActionError } from "@/hooks/use-action-error";
import { useStableEvent } from "@/hooks/use-stable-event";
import { useSessionStore } from "@/stores/session-store";
import { ArtifactLinkContext } from "./artifact-link-context";
import { groupByLineage, type PreviewLineage } from "./model";
import { kindLabel, PreviewThumb } from "./parts";
import { useArtifactReview } from "./use-artifact-review";
import {
  usePreviewsActions,
  usePreviewsGallery,
  usePreviewsHttpBase,
  usePreviewsSupported,
} from "./use-previews";
import { PreviewZoom } from "./zoom";

/** What the conversation's tiles read: the thread's gallery and stable ways to open a version. */
interface ThreadArtifacts {
  gallery: PreviewGallery | undefined;
  httpBase: string | null;
  canAct: boolean;
  openInBrowser: (version: PreviewVersion) => void;
  enlarge: (versionId: string) => void;
}

const ThreadArtifactsContext = createContext<ThreadArtifacts | null>(null);

/** The enlarged artifact, by key, so its versions and ratings follow the live gallery. */
interface ZoomTarget {
  lineage: string;
  workspaceId: string | undefined;
  versionId: string;
}

function lineageOf(gallery: PreviewGallery, target: ZoomTarget): PreviewLineage | null {
  const versions = gallery.versions.filter(
    (version) => version.lineage === target.lineage && version.workspaceId === target.workspaceId,
  );
  return groupByLineage(versions)[0] ?? null;
}

/**
 * Gives one thread's conversation its artifact tiles and links. It reads the same
 * workspace-scoped gallery the Artifacts card shows, so a tile or link can only open what the
 * card could. With a direct connection, opening goes to the browser viewer at once; without
 * one, it enlarges the artifact in place, which still shows its title and versions.
 */
export function ArtifactLinkProvider({
  serverId,
  agentId,
  children,
}: {
  serverId: string | null | undefined;
  agentId: string;
  children: ReactNode;
}) {
  if (!serverId) return children;
  return (
    <ThreadArtifactsProvider key={`${serverId}:${agentId}`} serverId={serverId} agentId={agentId}>
      {children}
    </ThreadArtifactsProvider>
  );
}

function ThreadArtifactsProvider({
  serverId,
  agentId,
  children,
}: {
  serverId: string;
  agentId: string;
  children: ReactNode;
}) {
  const supported = usePreviewsSupported(serverId);
  const gallery = usePreviewsGallery(serverId, agentId, supported).data;
  const agentWorkspaceId = useSessionStore((state) => {
    const session = state.sessions[serverId];
    const agent = session?.agentDetails.get(agentId) ?? session?.agents.get(agentId);
    return agent?.workspaceId;
  });
  const workspaceId = gallery?.versions[0]?.workspaceId ?? agentWorkspaceId;
  const { markSeen } = useArtifactReview({ serverId, agentId, workspaceId, gallery });
  const httpBase = usePreviewsHttpBase(serverId);
  const actions = usePreviewsActions(serverId, agentId, httpBase);
  const reportError = useReportActionError();
  const [zoom, setZoom] = useState<ZoomTarget | null>(null);
  const zoomLineage = useMemo(
    () => (zoom && gallery ? lineageOf(gallery, zoom) : null),
    [gallery, zoom],
  );
  // Clear zoom when its lineage disappears so a later publish under the same key never pops open.
  useEffect(() => {
    if (zoom && gallery && !zoomLineage) setZoom(null);
  }, [gallery, zoom, zoomLineage]);
  const markVersionSeen = useStableEvent((version: PreviewVersion) => {
    if (version.kind !== "url") markSeen(version.id);
  });
  const openInBrowser = useStableEvent((version: PreviewVersion) => {
    if (httpBase && actions.canAct) markVersionSeen(version);
    actions.openInBrowser(version);
  });
  const zoomActions = useMemo(() => ({ ...actions, openInBrowser }), [actions, openInBrowser]);
  const enlarge = useStableEvent((versionId: string) => {
    const version = gallery?.versions.find((candidate) => candidate.id === versionId);
    if (!version) return;
    markVersionSeen(version);
    setZoom({ lineage: version.lineage, workspaceId: version.workspaceId, versionId });
  });
  // Stable, so messages that render links do not re-render when connection status changes.
  const openLink = useStableEvent((versionId: string) => {
    if (!gallery) {
      reportError(new Error("Artifacts are still loading. Try the link again in a moment."));
      return;
    }
    const version = gallery.versions.find((candidate) => candidate.id === versionId);
    if (!version) {
      reportError(new Error("This artifact is not in this workspace, or it has been removed."));
      return;
    }
    if (httpBase) openInBrowser(version);
    else enlarge(versionId);
  });
  const closeZoom = useCallback(() => setZoom(null), []);
  const value = useMemo<ThreadArtifacts>(
    () => ({ gallery, httpBase, canAct: actions.canAct, openInBrowser, enlarge }),
    [actions.canAct, enlarge, gallery, httpBase, openInBrowser],
  );
  return (
    <ArtifactLinkContext.Provider value={openLink}>
      <ThreadArtifactsContext.Provider value={value}>
        {children}
        {zoom && zoomLineage ? (
          <PreviewZoom
            serverId={serverId}
            lineage={zoomLineage}
            initialVersionId={zoom.versionId}
            httpBase={httpBase}
            actions={zoomActions}
            onViewVersion={markVersionSeen}
            onClose={closeZoom}
          />
        ) : null}
      </ThreadArtifactsContext.Provider>
    </ArtifactLinkContext.Provider>
  );
}

/**
 * The tile drawn where an agent published an artifact. Falls back to the plain tool row
 * outside a thread's conversation, while the gallery loads, or when the version was removed
 * or is outside this workspace.
 */
export function InlineArtifactTile({
  versionId,
  children,
}: {
  versionId: string;
  children?: ReactNode;
}) {
  const artifacts = useContext(ThreadArtifactsContext);
  const version = artifacts?.gallery?.versions.find((candidate) => candidate.id === versionId);
  if (!artifacts || !version) return children ?? null;
  return <ArtifactTileView version={version} artifacts={artifacts} />;
}

function ArtifactTileView({
  version,
  artifacts,
}: {
  version: PreviewVersion;
  artifacts: ThreadArtifacts;
}) {
  const { httpBase, canAct, openInBrowser, enlarge } = artifacts;
  const open = useCallback(() => openInBrowser(version), [openInBrowser, version]);
  const enlargeThis = useCallback(() => enlarge(version.id), [enlarge, version.id]);
  const direct = httpBase !== null;
  return (
    <View style={styles.container} testID={`inline-artifact-${version.id}`}>
      <PressHighlight
        onPress={direct ? open : enlargeThis}
        accessibilityRole="button"
        accessibilityLabel={direct ? `Open ${version.title}` : `Enlarge ${version.title}`}
        style={styles.thumbButton}
      >
        <PreviewThumb version={version} httpBase={httpBase} style={styles.thumb} />
      </PressHighlight>
      <View style={styles.body}>
        <Text style={styles.title} numberOfLines={2}>
          {version.title}
        </Text>
        <Text style={styles.meta} numberOfLines={1}>
          {`${kindLabel(version.kind)} · v${version.number}`}
        </Text>
        <View style={styles.actions}>
          <Button
            variant="default"
            size="sm"
            leftIcon={ExternalLink}
            disabled={!direct || !canAct}
            onPress={open}
            accessibilityHint="Opens the page in your browser, where you can rate and comment"
            testID="inline-artifact-open"
          >
            Open
          </Button>
          <Button
            variant="outline"
            size="sm"
            leftIcon={Maximize2}
            onPress={enlargeThis}
            testID="inline-artifact-enlarge"
          >
            Enlarge
          </Button>
        </View>
        {direct ? null : (
          <Text style={styles.note}>
            Opening the page needs a direct connection to this computer. Enlarge shows what this
            connection can.
          </Text>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flexDirection: "row",
    gap: theme.spacing[3],
    padding: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    marginVertical: theme.spacing[1.5],
    alignSelf: "flex-start",
    maxWidth: 560,
    width: "100%",
  },
  thumbButton: {
    width: 160,
    borderRadius: theme.borderRadius.sm,
    overflow: "hidden",
  },
  thumb: {
    width: 160,
    aspectRatio: 16 / 10,
  },
  body: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  meta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
    marginTop: theme.spacing[1],
  },
  note: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
