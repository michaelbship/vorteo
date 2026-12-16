import type { DevMigrationProgress } from "@getpaseo/protocol/dev-environment";

export type ReportMigrationProgress = (progress: DevMigrationProgress) => void;

// Report only after the caller has finished the item, including intentionally
// backup-only records. A failed write never advances the count on its own.
export function* migrationItems<T>(
  items: readonly T[],
  report: ReportMigrationProgress | undefined,
  phase: DevMigrationProgress["phase"],
  group: DevMigrationProgress["group"],
): Generator<T> {
  if (!items.length) return;
  let processed = 0;
  const publish = () => report?.({ phase, group, processed, total: items.length });
  publish();
  for (const item of items) {
    yield item;
    processed++;
    publish();
  }
}
