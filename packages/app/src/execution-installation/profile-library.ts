import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ProfileLibrary } from "@getpaseo/protocol/agent-profile";
import { useFetchQuery } from "@/data/query";
import { useOwnerAccess } from "./owner-access";
import { readExecutionInstallation } from "./policy";

export {
  PROFILE_LIBRARY_HEADER,
  ProfileLibraryChanged,
  ProfileLibraryRefused,
  requestProfileLibrary,
} from "./profile-library-request";
import { ProfileLibraryChanged, requestProfileLibrary } from "./profile-library-request";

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
      // A poll that left before this save must not land after it and put the older list back.
      await queryClient.cancelQueries({
        queryKey: ["installation-profile-library", installationId],
      });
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
