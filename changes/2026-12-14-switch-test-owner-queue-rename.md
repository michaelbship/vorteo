### Fixes

- Renamed the account-order `ownerQueue` test helper in `profile-switch/switch.test.ts` to `heldOwnerQueue` so it does not collide with the upstream `ownerQueue` helper merged from `origin/main`.

## Maintenance review

Test-only rename in `packages/server/src/server/agent/profile-switch/switch.test.ts`; no runtime, wire, or doc changes.
