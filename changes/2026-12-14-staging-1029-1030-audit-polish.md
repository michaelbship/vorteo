### Fixes

- Refuse withdrawal instead of unlinking an unreadable or half-written local Antigravity token file in `writeAntigravityAccessProjection` so a racing local Dev sign-in write is never deleted.
- Pass `submissionKey` (when supported) and clear stale send/uncertain-command state in `runReplyOwnerCommand` to match typed `!` owner commands.
- Add `COMPAT(genericAccountCreation)` annotations in protocol and WebSocket server capability declarations.

## Maintenance review

Targeted hardening from independent PR `#1029` and `#1030` audits; preserves all wire and capability contracts and adds a POSIX regression test for corrupt-token withdrawal refusal.
