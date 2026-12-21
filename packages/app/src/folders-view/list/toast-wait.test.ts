import { expect, it } from "vitest";
import { showAfterPendingArchives } from "./toast-wait";

it("holds our Undo toast while a thread archive's Undo is pending, then shows it", async () => {
  let pending = 1;
  let shown = 0;
  const waited = Promise.withResolvers<void>();
  showAfterPendingArchives(
    () => {
      shown += 1;
      return () => undefined;
    },
    {
      pending: () => pending,
      async wait() {
        pending = 0;
        waited.resolve();
      },
    },
  );
  expect(shown).toBe(0);
  await waited.promise;
  await Promise.resolve();
  expect(shown).toBe(1);
});
