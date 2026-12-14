### Fixes

- Restore connected-host observations when a logical client retries before its parent has reconnected. Integration tests verify the destination releases each old channel. The recovered route uses the current permission ceiling.

## Maintenance review

Reviewed the connected-hosts inventory. Route recovery now honors the documented behavior when the parent reconnects after its logical client starts retrying. The permission model and onboarding stay the same.
