### Fixes

- Status marks stop after five minutes without use even when the system clock is corrected meanwhile: the idle period is measured on the monotonic clock.

## Maintenance review

Scope is `packages/app/src/utils/page-attention.ts`: the page's attention store uses `pageAttentionClock` (`performance.now()`) instead of `Date.now()`. Found by an edge-case review; covered by a focused unit test. The inventory gains one review line; README overview and onboarding are unchanged.
