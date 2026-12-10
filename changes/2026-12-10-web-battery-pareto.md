### Fixes

- Move web `LoadingSpinner` and `SyncedLoader` animations off per-frame JS Reanimated loops onto compositor-driven Web Animations API, pause web status/loader animations when their panel is hidden, collapsed, or the tab is backgrounded, and cap retained web workspaces from 10 to 2 (2-minute TTL) to cut browser CPU, GPU, and memory draw.

## Maintenance review

Client-only web animation and deck-retention tuning; feature inventory, README overview, and onboarding are unchanged.
