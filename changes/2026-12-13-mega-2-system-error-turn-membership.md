### Bug fixes

- Keeps daemon `system-error-*` and replayed `quota_exhausted` rows classified as error notices for turn timing, reply footers, response copy, pre-baseline tail ID reservation, and live stream coalescing after merging `#997`/`#828`.

## Maintenance review

Aligns Part 129's `isSystemErrorRow` checks with `#997`/`#828` across `turn-membership.ts`, `session-stream-reducers.ts`, and `agent-stream-coalescer.ts`, with unit test coverage for each. README overview and onboarding are unchanged.
