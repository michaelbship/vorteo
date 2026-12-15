### Fixes

- Pass `submissionKey` (when supported) and clear stale send/uncertain-command state in `runReplyOwnerCommand` to match typed `!` owner commands.
- Add `COMPAT(genericAccountCreation)` annotations in protocol and WebSocket server capability declarations.

## Maintenance review

Targeted hardening from independent PR `#1029` and `#1030` audits; preserves all wire and capability contracts.
