import { useMemo } from "react";
import { useFetchQuery } from "@/data/query";
import { readExecutionInstallation } from "./policy";
import { requestProfileLibrary } from "./profile-library-request";

/** The shared profile list's one default and its order: what an account starts on. */
export interface LibraryStart {
  defaultProfileId: string | null;
  order: readonly string[];
  aliases?: Readonly<Record<string, string>>;
}

export interface LibraryStartState {
  library: LibraryStart | undefined;
  isLoading: boolean;
}

/**
 * The shared profile list as the new-thread draft needs it, read once and kept with the
 * Settings list's own query. Undefined until it is read, when the coordinator predates the list,
 * or while owner access is locked (the route answers 401). Exposes `isLoading` so cold-start
 * drafts wait for the in-flight query before falling back to the first fitting profile.
 *
 * KNOWN-LIMITATION(account-default-needs-owner-access): while owner access is locked the draft
 * cannot read the list, so an account starts on the first profile that fits in the list's order
 * rather than on the list's default; accepted because the daemon's settings carry only the
 * per-provider groups, whose defaults are not the list's one default; to close: have the daemon
 * publish the list's defaultProfileId with the groups.
 */
export function useLibraryStartState(): LibraryStartState {
  const installation = readExecutionInstallation();
  const query = useFetchQuery({
    queryKey: ["installation-profile-library", installation?.installationId],
    queryFn: () => requestProfileLibrary(),
    enabled: installation !== null,
    retry: false,
    refetchOnWindowFocus: false,
    dataShape: "value",
    staleTimeMs: 30_000,
  });
  const library = query.data?.profileLibrary;
  const value = useMemo(
    () =>
      library
        ? {
            defaultProfileId: library.defaultProfileId,
            order: library.profiles.map((profile) => profile.id),
            aliases: library.aliases,
          }
        : undefined,
    [library],
  );
  return { library: value, isLoading: installation !== null && query.isLoading };
}

export function useLibraryStart(): LibraryStart | undefined {
  return useLibraryStartState().library;
}
