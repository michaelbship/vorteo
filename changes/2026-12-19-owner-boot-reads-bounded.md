### Fixes

- Installation controls no longer wait forever on a stalled startup read. The owner bootstrap and the light boot status give up after 15 seconds, body included: a stalled bootstrap leaves the controls locked with a password unlock available, and a stalled boot status falls back to the full refresh.
- Opening Maintenance or Settings while a light check is running loads the admin details once instead of twice, and reopening after light-only checks reloads them once instead of showing the old snapshot.

## Maintenance review

Scope is `packages/app/src/execution-installation/client.ts` (`OWNER_BOOT_READ_TIMEOUT_MS`, an abort deadline on the `bootstrap` and `boot-status/query` requests only) and `panel-model.ts` (a promoted read answers full refreshes requested before it started; a light-only cycle marks the loaded details stale). Found by an edge-case review; each case failed in a focused test before the change. No wire or server change. The inventory gains one review line; README overview and onboarding are unchanged.
