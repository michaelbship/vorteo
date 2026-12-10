import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import type { ProfileLibrary } from "@getpaseo/protocol/agent-profile";
import {
  InstallationProfilesSnapshotSchema,
  type InstallationProfilesSnapshot,
} from "@getpaseo/protocol/execution-installation";
import { useFetchQuery } from "@/data/query";
import { OwnerAccessExpired } from "./client";
import { useOwnerAccess } from "./owner-access";
import { readExecutionInstallation } from "./policy";

/** Asks the coordinator for the shared profile list; older coordinators ignore it. */
export const PROFILE_LIBRARY_HEADER = "X-Vorteo-Profile-Library";

/** Another app saved profiles since this list was read. The owner's edit is kept. */
export class ProfileLibraryChanged extends Error {
  constructor() {
    super("Profiles changed elsewhere. Your edit is kept; save again to apply it on top.");
    this.name = "ProfileLibraryChanged";
  }
}

/** The coordinator refused one profile, for example one older readers could not launch. */
export class ProfileLibraryRefused extends Error {
  constructor(
    message: string,
    readonly profileId: string | undefined,
  ) {
    super(message);
    this.name = "ProfileLibraryRefused";
  }
}

const ErrorBody = z.object({ error: z.string(), profileId: z.string().optional() });

export async function requestProfileLibrary(
  save?: { expectedRevision: number; library: ProfileLibrary },
  fetcher: typeof fetch = fetch,
): Promise<InstallationProfilesSnapshot> {
  const response = await fetcher(
    `/api/installation/owner/${save ? "profiles/library" : "profiles/read"}`,
    {
      method: save ? "PUT" : "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers: { "Content-Type": "application/json", [PROFILE_LIBRARY_HEADER]: "1" },
      body: JSON.stringify(save ?? {}),
    },
  );
  if (response.status === 401) {
    throw new OwnerAccessExpired(
      "Unlock Installation controls in General settings to edit profiles.",
    );
  }
  if (!response.ok) {
    const detail = ErrorBody.safeParse(await response.json().catch(() => null));
    if (response.status === 409) throw new ProfileLibraryChanged();
    if (response.status === 400 && detail.success) {
      throw new ProfileLibraryRefused(detail.data.error, detail.data.profileId);
    }
    throw new Error(detail.success ? detail.data.error : "Unable to load profiles.");
  }
  return InstallationProfilesSnapshotSchema.parse(await response.json());
}

/**
 * The installation's shared profile list. `library` is undefined when the coordinator
 * predates it; the caller then shows the per-provider profile settings as before.
 */
export function useProfileLibrary() {
  const owner = useOwnerAccess();
  const installation = readExecutionInstallation();
  const queryClient = useQueryClient();
  const key = ["installation-profile-library", installation?.installationId];
  const query = useFetchQuery({
    queryKey: key,
    queryFn: () => requestProfileLibrary(),
    enabled: installation !== null && owner.status === "unlocked",
    refetchInterval: 5000,
    retry: false,
    dataShape: "value",
    staleTimeMs: 5000,
  });
  const installationId = installation?.installationId;
  const save = useCallback(
    async (expectedRevision: number, library: ProfileLibrary) => {
      try {
        const saved = await requestProfileLibrary({ expectedRevision, library });
        queryClient.setQueryData(["installation-profile-library", installationId], saved);
        queryClient.setQueryData(["installation-profiles", installationId], saved);
        return saved;
      } catch (error) {
        if (error instanceof ProfileLibraryChanged) {
          await queryClient.invalidateQueries({
            queryKey: ["installation-profile-library", installationId],
          });
        }
        throw error;
      }
    },
    [queryClient, installationId],
  );
  return {
    ...query,
    installation,
    library: query.data?.profileLibrary,
    revision: query.data?.revision,
    save,
  };
}
