### Fixes

- Stop the daemon from crashing when GitHub fails the owner configuration read that Lean Factory makes while attaching delivery. The detached attachment now logs the failure as "Lean Factory delivery initialization failed" and the next reconcile retries it.

## Maintenance review

- Scope is `packages/server/src/server/factory/lean/bootstrap.ts`: `attachDelivery` read delivery authority before its `try` block, and both callers detach it with `void`, so a rejected read had no handler and reached the daemon's unhandled rejection policy. The read now runs inside the existing handler. The global policy is unchanged.
- One regression case in `triage-authority.test.ts` fails the repository read made by the detached attachment and asserts no unhandled rejection and a logged retry. It fails on the previous source and passes with the fix.
- Verified locally: `npm run lint`, `npm run typecheck`, and `npx vitest run src/server/factory/lean/triage-authority.test.ts --bail=1`. The customizations inventory and README are unchanged because no feature or limitation changed.
