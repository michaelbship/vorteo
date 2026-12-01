### Fixes

- Cold and stale agent directory syncs now paginate in 15-agent pages instead of requesting an unpaginated full-directory snapshot frame, preventing oversized responses from blocking WebSocket heartbeats and causing reconnect loops over Wi-Fi.
- Tapping the sidebar sync retry button now shows an immediate spinner, reconnects an offline sidebar host (bypassing probe backoff) before retrying sync, and reports the outcome.

## Maintenance review

Interface-only fix across `packages/app/src/runtime/directory-sync/index.ts`, `packages/app/src/runtime/host-runtime.ts`, `packages/app/src/sidebar-state/use-sidebar-sync.ts`, and `packages/app/src/sidebar-state/status.tsx`, with focused unit tests in `packages/app/src/runtime/directory-sync/index.test.ts`, `packages/app/src/runtime/host-runtime.test.ts`, and `packages/app/src/sidebar-state/status.test.tsx`. No `docs/vorteo-customizations.md` inventory change needed. Verified with Vitest (`directory-sync/index.test.ts`, `host-runtime.test.ts`, `sidebar-state/sync.test.ts`, `sidebar-state/status.test.tsx`), `oxlint`, `oxfmt --check`, and `@getpaseo/app` source typecheck. Eligible for guarded static web publication without a daemon restart via Builds.
