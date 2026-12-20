### Maintenance

- Include `fetchedAt` in the two signed-out usage observer test fixtures so they match `ProviderUsageService` stamping `fetchedAt` onto available readings on `main`.

## Maintenance review

Test-only update on `fix/signed-out-account-hold` after Builds' combined integration run against `origin/main` (`e3ce498f6`), where PR #1112 stamps `fetchedAt` onto available readings that lack one before `onReadings` observes them.

Adding an explicit `fetchedAt` timestamp to the two new `ProviderUsageService` test fixtures keeps exact equality assertions (`expect(observed).toEqual([[usage]])`) passing both on this branch and once merged with `origin/main`, with no runtime change.

Verified with `packages/server/src/services/quota-fetcher/service.test.ts` (103/103 passed), format, lint and full workspace typecheck.
