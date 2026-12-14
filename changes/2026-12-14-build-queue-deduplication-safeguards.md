### Fixes

- Hardened Build queue status deduplication across queue script, server status reader, and app view model: `queueStatus()` keys group identities and memory deferrals by canonical `jobKey()` and disambiguates colliding Builds gate marker IDs; the server status reader and app build-queue model deduplicate verified rows by ID using first-seen, running-preferred semantics.

## Maintenance review

Updated `scripts/heavy-job.mjs`, `packages/server/src/server/heavy-jobs/status-reader.ts`, `packages/app/src/build-queue/model.ts`, and their unit tests without altering wire compatibility or README onboarding.
