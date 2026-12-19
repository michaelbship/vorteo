### Features

- The app's sidebar cache carries the records for folders that hold threads both ways: preferred places, starting places, removed-folder forwards and the folder sidebar's tree. Each is left out until the sidebar host sends it, so a sidebar without them reads as before, and the stored cache needs no version step.
- These records stay with the sidebar host that sent them. A host with no sidebar yet is not seeded with them from this device's cache, edits to them wait in a queue of their own that an earlier app version does not rewrite, and they are held, not sent and not reported as saved, while the host does not advertise `threadFolders`. Held edits go as soon as it does.
- A malformed optional record in the stored sidebar cache is dropped alone instead of discarding the cache.

## Maintenance review

Added the "Folders that hold threads: app cache and sync" inventory entry. No component or screen changes. README overview and onboarding are unchanged.
