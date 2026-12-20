### Fixes

- A macOS snapshot whose large-file clone fails part-way, for example on a full disk, now reports the clone's own error instead of "file exists".

## Maintenance review

Scope is `copyIntoSnapshot` in `packages/server/src/server/execution-installation/snapshots.ts`: when the exclusive copy after a failed clone collides with the clone's partial file, the clone's failure is rethrown. The capture still discards its staging tree, and nothing is deleted outside it. macOS only; not tested on Linux, where this path does not run. Found by an edge-case review. The inventory gains one review line; README overview and onboarding are unchanged.
