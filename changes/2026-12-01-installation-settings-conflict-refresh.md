### Fixes

- Invalidated the cached shared installation settings immediately when a save fails with a revision conflict (`409`), so updated concurrent values appear without waiting for the 60-second background poll.

## Maintenance review

Client-only query invalidation on `InstallationSettingsConflictError`; preserves conflict alerts and unsaved form drafts while refreshing the latest server snapshot.
