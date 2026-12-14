import {
  previewBrokerIsStale,
  readPreviewBrokerStatus,
  type PreviewBrokerStatus,
} from "../../preview-broker-status.js";
import { readWorkspacePreviewOrigin } from "../../workspace-preview-origin.js";
import type { PersistedWorkspaceRecord } from "../../workspace-registry.js";
import type { LeanViewDetails } from "./view.js";

interface PreviewReaders {
  status(): Promise<PreviewBrokerStatus | null>;
  origin(workspaceId: string, service: string): Promise<string | null>;
  now(): number;
}

type PreviewWorkspace = Pick<
  PersistedWorkspaceRecord,
  "projectId" | "workspaceId" | "archivedAt" | "displayName" | "title"
>;

export async function readProjectPreviews(
  projectId: string,
  workspaces: { list(): Promise<PreviewWorkspace[]> },
  readers: PreviewReaders = {
    status: readPreviewBrokerStatus,
    origin: readWorkspacePreviewOrigin,
    now: Date.now,
  },
): Promise<NonNullable<LeanViewDetails["previews"]>> {
  const status = await readers.status();
  const now = readers.now();
  if (!status || previewBrokerIsStale(status, now / 1000)) return [];
  const projectWorkspaces = new Map(
    (await workspaces.list())
      .filter((workspace) => workspace.projectId === projectId && workspace.archivedAt === null)
      .map((workspace) => [workspace.workspaceId, workspace]),
  );
  const open = [...status.services.values()].filter(
    ({ workspaceId, desired }) => desired === "running" && projectWorkspaces.has(workspaceId),
  );
  return Promise.all(
    open.map(async (preview) => {
      const workspace = projectWorkspaces.get(preview.workspaceId)!;
      const ready = preview.status === "ready";
      const url = ready ? await readers.origin(preview.workspaceId, preview.service) : null;
      const updatedAt = Math.min((preview.checkedAt ?? status.publishedAt) * 1000, now);
      return {
        workspaceId: preview.workspaceId,
        title: `${workspace.title ?? workspace.displayName} · ${preview.service}`,
        state: preview.status ?? "pending",
        url,
        updatedAt: new Date(updatedAt).toISOString(),
      };
    }),
  );
}
