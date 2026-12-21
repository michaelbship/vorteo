### Fixes

- Preserve `queuedMessageCount` and `activeProviderSubagentCount` in the local replica cache and across timeline sync updates so sidebar badges do not reset to zero after a reload.
- Prevent `InstallationClient.unlock()` and `InstallationPanelModel.initialize()` from racing with an in-flight session restore, bound `owner-access` metadata reads with the startup timeout, handle legacy HTML responses on `boot-status/query`, and sanitize unexpected `liveDevError` failures.
- Keep loaded overlay render errors propagating to `RootErrorBoundary` instead of reporting them as download failures, capture `Escape` while an overlay chunk is downloading, and add a `Reload` action to lazy panel load failures on web.
- Clear the embedded-frame attention flag when a tab hides, clamp page-attention timers to non-negative delays, attach `visibilitychange` on `document`, and catch initial web locale preload errors.
- Fix RFC 9110 wildcard quality weight handling for `identity` in `selectEncoding()`, keep `406` responses uncached, fence coalesced provider snapshot slots on router unmount/invalidation, notify queue count listeners from `MessageQueueService.read()`, and remove partial or locked macOS snapshot clones before reporting clone failures.
- Tighten protocol AOT validation and codegen (`v.intersection` error reporting, atomic output writes, Windows-safe watcher invocation, prefault unknown-field scoping, and regex-complete string format allowlisting).

## Maintenance review

Addressed review findings across PR #1110 covering replica cache persistence, owner session races, deferred overlay error handling, lazy panel recovery, page attention lifecycle, HTTP encoding negotiation, macOS snapshot partial-file/flag cleanup, and AOT validator generation. Removed a duplicated maintenance review entry from `docs/vorteo-customizations.md` (already carried by `changes/2026-12-15-unistyles-incremental-cssom.md`) and updated `branded-loaders.spec.ts` to match immediate boot overlay removal. README overview and onboarding are unchanged.
