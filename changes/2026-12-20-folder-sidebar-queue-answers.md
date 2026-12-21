### Fixes

- Filing a thread in a folder made on this device no longer hangs while the sidebar's Host is offline. The move is refused with the dialog's own words, and a filing that waited uses the thread as it is when written.

## Maintenance review

The queue's answer is a move into "synced", counted in `state/sidebar-acknowledgement.ts`; a waiter answers `false` when the sidebar's Host changes. The old tidy run converts that answer for its own type until the tidy runner replaces it. The inventory is updated with the tidy readiness change. README overview and onboarding are unchanged because the folder sidebar is not mounted yet.
