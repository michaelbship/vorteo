import { expect, it } from "vitest";
import {
  archiveAwareToasts,
  createArchiveToastQueue,
  showHeld,
  type ArchiveWaitPorts,
} from "./toast-wait";

/** Archives pending as the test says; each wait finishes only when the test lets it. */
function heldArchives() {
  const state = { pending: 1 };
  const waits: PromiseWithResolvers<void>[] = [];
  const ports: ArchiveWaitPorts = {
    pending: () => state.pending,
    wait() {
      const wait = Promise.withResolvers<void>();
      waits.push(wait);
      return wait.promise;
    },
  };
  return { state, waits, ports };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
}

it("holds our Undo toast while a thread archive's Undo is pending, then shows it", async () => {
  const archives = heldArchives();
  const queue = createArchiveToastQueue(archives.ports);
  let shown = 0;
  queue.show(() => {
    shown += 1;
    return () => undefined;
  });
  expect(shown).toBe(0);
  archives.state.pending = 0;
  archives.waits[0]!.resolve();
  await settle();
  expect(shown).toBe(1);
});

it("M6: held toasts show in the order they were asked for, and a cancelled one stops waiting", async () => {
  const archives = heldArchives();
  const queue = createArchiveToastQueue(archives.ports);
  const shown: string[] = [];
  function toast(name: string) {
    return () => {
      shown.push(name);
      return () => undefined;
    };
  }
  queue.show(toast("move-1"));
  queue.show(toast("move-2"));
  archives.state.pending = 0;
  // However the waits finish, the newer toast is shown last, so it is the one left on screen.
  for (const wait of archives.waits.toReversed()) wait.resolve();
  await settle();
  expect(shown).toEqual(["move-1", "move-2"]);

  const cancelled = heldArchives();
  const later = createArchiveToastQueue(cancelled.ports);
  const cancel = later.show(toast("dropped"));
  cancel();
  cancelled.waits[0]?.resolve();
  await settle();
  // Nothing is left to show, so nothing keeps polling.
  expect(cancelled.waits).toHaveLength(1);
  expect(shown).not.toContain("dropped");
});

it("H4: every folder message waits behind an archive's Undo, and a held tidy toast counts as shown", async () => {
  const archives = heldArchives();
  const queue = createArchiveToastQueue(archives.ports);
  const calls: string[] = [];
  const toast = {
    show(content: unknown) {
      calls.push(`show ${String(content)}`);
      return () => undefined;
    },
    error(message: string) {
      calls.push(`error ${message}`);
    },
  };
  const messages = archiveAwareToasts(toast, queue);
  const tidied = showHeld(queue, () => toast.show("Folders tidied"));
  messages.error("Some names could not be changed.");
  messages.show("1 folder changed and was left as it was.");
  // The archive's Undo is still on screen: nothing of ours covers it.
  expect(calls).toEqual([]);
  // The waiting tidy toast still takes its report, instead of a separate toast.
  expect(tidied.waiting()).toBe(true);
  archives.state.pending = 0;
  archives.waits[0]!.resolve();
  await settle();
  expect(calls).toEqual([
    "show Folders tidied",
    "error Some names could not be changed.",
    "show 1 folder changed and was left as it was.",
  ]);
  expect(tidied.waiting()).toBe(false);
});
