### Fixes

- Fixed Google/Antigravity rollover reading freshness across its 5-minute poll floor, disabled unsupported gateway rollover edits on routed container daemons while surfacing next-model errors, made `grok_x_search` opt-in by default, fixed canonical `--cwd` paths on macOS, and rejected deletion of built-in providers before checking refresh state.

## Maintenance review

Wave 1 (`mega/accounts`, PR #1121) unstacked onto `main` without Theme PR #1115. Updates `account-order/walk.ts` to use `GOOGLE_READING_MAX_AGE_MS` (6m 20s) for `antigravity` readings, relaxes `UsageRolloverSchema` to `z.object` for forward compatibility, disables gateway rollover edits for container environments in `account-order-settings.tsx` while displaying `nextModel` errors, defaults `grokSearchSettings.enabled` to `false` (opt-in), canonicalizes `x-search.ts` temporary `--cwd` via `realpath`, and validates `planProviderRemoval` before `assertProviderCanBeRemoved` in `session.ts`. Verified with `build:server`, protocol/server/app/`grok-provider` unit tests, pre-commit typecheck/lint/format hooks, and secret scan.
