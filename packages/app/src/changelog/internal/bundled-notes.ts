import { useCallback, useEffect, useState } from "react";
import { assignUnreleasedEntries, parseChangelog, type ChangelogRelease } from "./parse-changelog";

export type BundledNotesState =
  | { status: "loading" }
  | { status: "ready"; releases: ChangelogRelease[] }
  | { status: "error" };

let pending: Promise<ChangelogRelease[]> | null = null;
let loaded: ChangelogRelease[] | null = null;

/**
 * Loads and parses the Vorteo release notes shipped with this build.
 *
 * They are about a megabyte, so they load on first open instead of at startup: on web they
 * arrive as their own chunk. A failed load is forgotten, so the next open tries again.
 */
export function loadBundledNotes(): Promise<ChangelogRelease[]> {
  if (!pending) {
    const attempt = import("./release-notes-text").then((module) => {
      loaded = assignUnreleasedEntries(parseChangelog(module.default));
      return loaded;
    });
    attempt.catch(() => {
      if (pending === attempt) pending = null;
    });
    pending = attempt;
  }
  return pending;
}

function readLoaded(): BundledNotesState {
  return loaded ? { status: "ready", releases: loaded } : { status: "loading" };
}

export interface BundledNotes {
  state: BundledNotesState;
  reload: () => void;
}

/** The bundled release notes, loaded the first time `enabled` turns on. */
export function useBundledNotes({ enabled }: { enabled: boolean }): BundledNotes {
  const [state, setState] = useState<BundledNotesState>(readLoaded);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    if (loaded) {
      const releases = loaded;
      setState((previous) =>
        previous.status === "ready" && previous.releases === releases
          ? previous
          : { status: "ready", releases },
      );
      return;
    }
    let current = true;
    setState({ status: "loading" });
    void (async () => {
      try {
        const releases = await loadBundledNotes();
        if (current) setState({ status: "ready", releases });
      } catch (error) {
        console.error("[Changelog] Failed to load the bundled release notes", error);
        if (current) setState({ status: "error" });
      }
    })();
    return () => {
      current = false;
    };
  }, [enabled, attempt]);

  const reload = useCallback(() => setAttempt((value) => value + 1), []);

  return { state, reload };
}
