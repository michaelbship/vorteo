### Maintenance

- The Host hears about a thread only when that call archives it. An internal thread, or one already archived, sends no notice. The merge watcher's own tests now supply the thread rule's dependency.

## Maintenance review

`archiveAgentCommand` notified the release for an unloaded internal record and for a record that was already archived, which could start a spurious or overlapping release. It now notifies only when a non-internal thread moves from unarchived to archived in this call; `archiveStoredAgent` reports whether it archived. The five dependency objects in the watcher's `index.test.ts` gain `archiveThreadsIfSafe`. The two in `behavior.test.ts` do not need it: those tests never switch thread folders on, so the watcher never calls `archiveThreadsIfSafe`. The lifecycle suite gains L4. The inventory entry is unchanged, because the notice was already described as "after the archive". README overview and onboarding are unchanged.
