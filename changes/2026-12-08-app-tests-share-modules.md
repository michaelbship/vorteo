### Maintenance

- App unit tests now load each module once per test worker instead of once per test file (`isolate: false`). Files that replace modules with `vi.mock`, `vi.doMock` or `vi.resetModules` still run in a fresh process each, chosen by reading each file, so no list needs upkeep. Files are split into three projects that run in turn (`unit`, `unit-page`, `unit-isolated`), because the runner keeps a worker only while the next file needs the same environment. The setup file restores timers, stubbed globals, environment variables and mock call records after every file, and two test files that changed the shared page now put it back. Full app unit suite on one loaded ten-core Mac with four workers: 334 s before, 185 s after, with the same result in every file. The 95 files that still need a fresh process take about 50 s of what remains.

## Maintenance review

Test configuration only; no shipped behavior changes. Added a "Shared-module app unit tests" bullet under tooling in the inventory. `packages/app/vitest.config.ts` now differs from upstream in its unit project, which is split in three, so an upstream edit to that block needs a manual merge. The configuration test names the `unit-page` project for its page-environment file. No test assertion changed.
