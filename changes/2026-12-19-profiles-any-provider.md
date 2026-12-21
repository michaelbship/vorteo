### Changed

- A shared profile can move all its models off the provider named in its id, and a new profile can use the provider-neutral id `shared-profile/any/<name>` (for example a gateway-only or cross-provider profile). Such profiles live only in the version 2 profile list; the per-provider groups older readers use skip them, and earlier aliases keep resolving.
- The profile editor finds models, modes and effort for a shared Claude or Codex profile on installations with several accounts, where the base `claude` or `codex` entry is disabled. Pay-per-use gateway accounts keep their own catalog and cannot shadow a subscription account's.

## Maintenance review

- Stored data: profiles that exist only in the version 2 list are dropped if the Host is rolled back to a version without that list. Recorded in the inventory as a rollback limit.
- Inventory entry added under Accounts and reusable workflows. Covered by the existing profile library migration, library and profile form tests, extended with moved and provider-neutral profiles. No wire change. README overview and onboarding are unchanged.
- Test names describe the behaviour they check.
- Tests: a routed new thread on a Claude-then-Codex profile, on a Host with no Claude account at all, starts its Codex entry on the one Codex account (`profile-route-launch.test.ts`).
