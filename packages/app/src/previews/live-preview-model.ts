import type { PreviewVersion } from "@getpaseo/protocol/previews";
import type { WorkspaceDescriptor } from "@/stores/session-store";

export type LivePreviewWorkspaceScript = WorkspaceDescriptor["scripts"][number];

export interface LivePreviewRowItem {
  key: string;
  serverId: string;
  workspaceId: string | null;
  script: LivePreviewWorkspaceScript | null;
  title: string;
  description: string | null;
  url: string;
  /** Optional project + host context shown in the global sidebar accordion. */
  projectLabel?: string | null;
  workspaceTitle?: string | null;
  hostLabel?: string | null;
  /** Registered live-url artifact version (if present) for deleting/unpinning entries. */
  artifactVersionId?: string;
  artifactLineage?: string;
  artifactAgentId?: string;
  /** True when the agent registered a preview image thumbnail for this live preview. */
  hasThumbnail?: boolean;
}

export interface HostPreviewEntry {
  serverId: string;
  workspaces: ReadonlyMap<string, WorkspaceDescriptor>;
  artifactsV2: boolean;
}

export function normalizeOrigin(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function normalizeLiveUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const pathname = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") : "/";
    return `${parsed.origin}${pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}

export function scriptPublicPreviewUrl(script: LivePreviewWorkspaceScript): string | null {
  return script.preview?.origin ?? script.publicProxyUrl ?? script.proxyUrl ?? null;
}

export function liveUrlLineageKey(version: PreviewVersion): string {
  return `${version.workspaceId ?? version.agentId}\n${version.lineage}`;
}

export function indexLatestLiveUrlsByLineage(
  versions: readonly PreviewVersion[],
): Map<string, PreviewVersion> {
  const latestByLineage = new Map<string, PreviewVersion>();
  for (const version of versions) {
    if (version.kind !== "url" || !version.liveUrl) continue;
    const key = liveUrlLineageKey(version);
    const existing = latestByLineage.get(key);
    if (!existing || version.number > existing.number || version.createdAt > existing.createdAt) {
      latestByLineage.set(key, version);
    }
  }
  return latestByLineage;
}

function isNewerVersion(candidate: PreviewVersion, current: PreviewVersion): boolean {
  if (candidate.createdAt !== current.createdAt) {
    return candidate.createdAt > current.createdAt;
  }
  return candidate.number > current.number;
}

function workspaceMatchesArtifact(
  version: PreviewVersion,
  workspaceId: string,
  requireExplicitWorkspace: boolean,
): boolean {
  if (version.workspaceId) return version.workspaceId === workspaceId;
  return !requireExplicitWorkspace;
}

/**
 * Selects at most one unconsumed URL artifact lineage belonging to `workspaceId` whose origin
 * matches `scriptUrl`. Exact normalized URL matches take precedence over other paths on the
 * same origin, and ties break toward the newest artifact. Only the chosen lineage is marked
 * consumed so distinct sibling lineages on the same origin remain visible as standalone rows.
 */
function claimMatchingUrlArtifact({
  workspaceId,
  scriptUrl,
  latestByLineage,
  consumedLineageKeys,
  requireExplicitWorkspace,
}: {
  workspaceId: string;
  scriptUrl: string;
  latestByLineage: ReadonlyMap<string, PreviewVersion>;
  consumedLineageKeys: Set<string>;
  requireExplicitWorkspace: boolean;
}): PreviewVersion | undefined {
  const scriptOrigin = normalizeOrigin(scriptUrl);
  if (!scriptOrigin) return undefined;
  const scriptNormalizedUrl = normalizeLiveUrl(scriptUrl);

  let bestKey: string | null = null;
  let bestVersion: PreviewVersion | undefined;
  let bestExact = false;

  for (const [lineageKey, version] of latestByLineage.entries()) {
    if (consumedLineageKeys.has(lineageKey)) continue;
    if (!version.liveUrl) continue;
    if (!workspaceMatchesArtifact(version, workspaceId, requireExplicitWorkspace)) continue;
    if (normalizeOrigin(version.liveUrl) !== scriptOrigin) continue;

    const exact =
      scriptNormalizedUrl !== null && normalizeLiveUrl(version.liveUrl) === scriptNormalizedUrl;
    if (
      !bestVersion ||
      (exact && !bestExact) ||
      (exact === bestExact && isNewerVersion(version, bestVersion))
    ) {
      bestKey = lineageKey;
      bestVersion = version;
      bestExact = exact;
    }
  }

  if (bestKey) consumedLineageKeys.add(bestKey);
  return bestVersion;
}

function resolveProjectLabel(workspace: WorkspaceDescriptor): string {
  return (
    workspace.projectCustomName?.trim() ||
    workspace.projectDisplayName?.trim() ||
    workspace.title?.trim() ||
    workspace.name
  );
}

function previewRank(item: LivePreviewRowItem): number {
  const state = item.script?.preview?.state;
  if (state === "ready" && item.script?.lifecycle === "running") return 0;
  if (state === "starting") return 1;
  if (state === "not_responding") return 2;
  return 3;
}

function artifactDescription(version: PreviewVersion | undefined): string | null {
  return version?.description ?? version?.note ?? null;
}

function buildManagedScriptRow({
  key,
  serverId,
  workspace,
  script,
  latestByLineage,
  consumedLineageKeys,
  requireExplicitWorkspace,
  hostLabel,
}: {
  key: string;
  serverId: string;
  workspace: WorkspaceDescriptor;
  script: LivePreviewWorkspaceScript;
  latestByLineage: ReadonlyMap<string, PreviewVersion>;
  consumedLineageKeys: Set<string>;
  requireExplicitWorkspace: boolean;
  hostLabel?: string;
}): LivePreviewRowItem | null {
  if (script.type !== "service" || !script.preview) return null;
  const url = scriptPublicPreviewUrl(script);
  if (!url) return null;
  const meta = claimMatchingUrlArtifact({
    workspaceId: workspace.id,
    scriptUrl: url,
    latestByLineage,
    consumedLineageKeys,
    requireExplicitWorkspace,
  });
  return {
    key,
    serverId,
    workspaceId: workspace.id,
    script,
    title: meta?.title ?? script.scriptName,
    description: artifactDescription(meta),
    url: meta?.liveUrl ?? url,
    ...(hostLabel !== undefined
      ? {
          projectLabel: resolveProjectLabel(workspace),
          workspaceTitle: workspace.title ?? workspace.name,
          hostLabel,
        }
      : {}),
    artifactVersionId: meta?.id,
    artifactLineage: meta?.lineage,
    artifactAgentId: meta?.agentId,
    hasThumbnail: Boolean(meta?.hasThumbnail),
  };
}

function buildStandaloneUrlRow({
  key,
  serverId,
  workspaceId,
  version,
  workspace,
  hostLabel,
}: {
  key: string;
  serverId: string;
  workspaceId: string | null;
  version: PreviewVersion;
  workspace?: WorkspaceDescriptor;
  hostLabel?: string;
}): LivePreviewRowItem | null {
  if (!version.liveUrl) return null;
  return {
    key,
    serverId,
    workspaceId,
    script: null,
    title: version.title,
    description: artifactDescription(version),
    url: version.liveUrl,
    ...(hostLabel !== undefined
      ? {
          projectLabel: workspace ? resolveProjectLabel(workspace) : (version.agentTitle ?? null),
          workspaceTitle: workspace ? (workspace.title ?? workspace.name) : null,
          hostLabel,
        }
      : {}),
    artifactVersionId: version.id,
    artifactLineage: version.lineage,
    artifactAgentId: version.agentId,
    hasThumbnail: Boolean(version.hasThumbnail),
  };
}

/**
 * Combines a workspace's managed Tailscale preview services with any `kind: "url"` artifact
 * entries so every active or crashed/stopped live preview shows its agent-provided title and
 * description, distinct same-origin artifact lineages are preserved once each, and another
 * workspace's metadata is never borrowed.
 */
export function collectWorkspaceLivePreviews({
  serverId,
  workspace,
  urlVersions,
}: {
  serverId: string;
  workspace: WorkspaceDescriptor | undefined;
  urlVersions: readonly PreviewVersion[];
}): LivePreviewRowItem[] {
  const latestByLineage = indexLatestLiveUrlsByLineage(urlVersions);
  const consumedLineageKeys = new Set<string>();
  const rows: LivePreviewRowItem[] = [];

  if (workspace) {
    for (const script of workspace.scripts) {
      const row = buildManagedScriptRow({
        key: `script:${workspace.id}:${script.scriptName}`,
        serverId,
        workspace,
        script,
        latestByLineage,
        consumedLineageKeys,
        requireExplicitWorkspace: false,
      });
      if (row) rows.push(row);
    }
  }

  for (const [lineageKey, version] of latestByLineage.entries()) {
    if (consumedLineageKeys.has(lineageKey)) continue;
    const row = buildStandaloneUrlRow({
      key: `url:${version.id}`,
      serverId,
      workspaceId: workspace?.id ?? version.workspaceId ?? null,
      version,
    });
    if (row) rows.push(row);
  }

  return rows;
}

/**
 * Collects all managed preview services and standalone `kind: "url"` artifacts for one host.
 * Managed script metadata matching is strictly scoped to the script's own workspace and
 * consumes only the single matched lineage, keeping sibling links on the same origin and
 * other workspaces' metadata intact.
 */
export function collectHostLivePreviews(
  entry: HostPreviewEntry,
  hostLabel: string,
  metaVersions: readonly PreviewVersion[],
): LivePreviewRowItem[] {
  const latestByLineage = indexLatestLiveUrlsByLineage(metaVersions);
  const consumedLineageKeys = new Set<string>();
  const rows: LivePreviewRowItem[] = [];

  for (const workspace of entry.workspaces.values()) {
    for (const script of workspace.scripts) {
      const row = buildManagedScriptRow({
        key: `${entry.serverId}:${workspace.id}:${script.scriptName}`,
        serverId: entry.serverId,
        workspace,
        script,
        latestByLineage,
        consumedLineageKeys,
        requireExplicitWorkspace: true,
        hostLabel,
      });
      if (row) rows.push(row);
    }
  }

  for (const [lineageKey, version] of latestByLineage.entries()) {
    if (consumedLineageKeys.has(lineageKey)) continue;
    const workspace = version.workspaceId ? entry.workspaces.get(version.workspaceId) : undefined;
    const row = buildStandaloneUrlRow({
      key: `${entry.serverId}:url:${version.id}`,
      serverId: entry.serverId,
      workspaceId: version.workspaceId ?? null,
      version,
      workspace,
      hostLabel,
    });
    if (row) rows.push(row);
  }

  return rows;
}

export function collectGlobalLivePreviews(
  hostEntries: readonly HostPreviewEntry[],
  hostLabels: ReadonlyMap<string, string>,
  metaByHost: ReadonlyMap<string, readonly PreviewVersion[]>,
): LivePreviewRowItem[] {
  const collected: LivePreviewRowItem[] = [];
  const hostsWithPreviews = new Set<string>();
  for (const entry of hostEntries) {
    const label = hostLabels.get(entry.serverId) ?? entry.serverId;
    const rows = collectHostLivePreviews(entry, label, metaByHost.get(entry.serverId) ?? []);
    if (rows.length > 0) hostsWithPreviews.add(entry.serverId);
    collected.push(...rows);
  }
  if (hostsWithPreviews.size <= 1) {
    for (const item of collected) item.hostLabel = null;
  }
  return collected.sort(
    (a, b) => previewRank(a) - previewRank(b) || a.title.localeCompare(b.title),
  );
}
