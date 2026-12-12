import { useMemo } from "react";
import { useFetchQuery } from "@/data/query";
import { readExecutionInstallation } from "./policy";
import { requestProfileLibrary } from "./profile-library-request";

/** The shared profile list's one default and its order: what an account starts on. */
export interface LibraryStart {
  defaultProfileId: string | null;
  order: readonly string[];
}

/**
 * The shared profile list as the new-thread draft needs it, read once and kept with the
 * Settings list's own query. Undefined until it is read, when the coordinator predates the list,
 * or while owner access is locked (the route answers 401).
 *
 * KNOWN-LIMITATION(account-default-needs-owner-access): while owner access is locked the draft
 * cannot read the list, so an account starts on the first profile that fits in the list's order
 * rather than on the list's default; accepted because the daemon's settings carry only the
 * per-provider groups, whose defaults are not the list's one default (review S1, 11 December);
 * to close: have the daemon publish the list's defaultProfileId with the groups.
 */
export function useLibraryStart(): LibraryStart | undefined {
  const installation = readExecutionInstallation();
  const query = useFetchQuery({
    queryKey: ["installation-profile-library", installation?.installationId],
    queryFn: () => requestProfileLibrary(),
    enabled: installation !== null,
    retry: false,
    dataShape: "value",
    staleTimeMs: 30_000,
  });
  const library = query.data?.profileLibrary;
  return useMemo(
    () =>
      library
        ? {
            defaultProfileId: library.defaultProfileId,
            order: library.profiles.map((profile) => profile.id),
          }
        : undefined,
    [library],
  );
}
