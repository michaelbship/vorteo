### Fixes

- Fix `mergeQueueHistory` so reloaded ACP/Antigravity threads reconcile queued submissions in place against ID-less/synthetic-chunk replayed `user_message` events instead of appending duplicate historical user messages past the latest assistant replies.
- Prevent `mergeQueueHistory` from pushing unmatched historical queued submissions past an untimestamped provider replay tail.

## Maintenance review

Scoped server-only history reconciliation fix with three new regression tests in `packages/server/src/server/message-queue/history.test.ts`; preserves all existing identity/turn matching, rewind suppression, and timestamped/empty-history restore behavior with zero wire or storage schema changes.
