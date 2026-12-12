### Maintenance

- Hold the simulated snapshot open until the upgrade observes contention, so the recovery test no longer depends on filesystem timing.

## Maintenance review

The test checks that Dev waits during capture and builds and verifies once across reloads. Runtime behavior and onboarding are unchanged.
