// Stop functions for helper servers this process started and has not stopped yet. Only this
// process's own children are ever added, so stopping them cannot reach another process's helper.
const live = new Set<() => Promise<void>>();

/** Tracks a started helper until the returned function is called from its stop path. */
export function trackHelperProcess(stop: () => Promise<void>): () => void {
  live.add(stop);
  return () => {
    live.delete(stop);
  };
}

/** Stops every helper still tracked, for test teardown. Returns how many it stopped. */
export async function stopTrackedHelperProcesses(): Promise<number> {
  const stops = [...live];
  live.clear();
  await Promise.allSettled(stops.map((stop) => stop()));
  return stops.length;
}
