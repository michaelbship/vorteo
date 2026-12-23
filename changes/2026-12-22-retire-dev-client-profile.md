### Fixes

- Retiring a legacy Dev container now removes it from every browser's active host list reliably, even on devices that did not reload between container deprecation and retirement, and keeps retired container IDs from blocking folder Tidy readiness.

## Maintenance review

After a Dev container is retired, `effectiveInstallationConfig` strips `container` from `config.public.environments`, leaving browsers without a cached `:retired:<installationId>` storage entry unable to tell a stale saved Dev container profile apart from a manually paired offline server. The coordinator now exposes `retiredEnvironmentId` as its own page global (`window.__VORTEO_RETIRED_ENVIRONMENT_ID__`, stripped before `window.__VORTEO_EXECUTION_INSTALLATION__` so strict older clients keep parsing unchanged). `HostRuntimeStore.filterRetiredProfiles` reads that global at boot, `HostRuntimeStore.retireExecutionEnvironment` hides the retired container immediately when the migration wizard or Settings observes a retired status (while preserving the rollback entry on disk), and `tidyBlock` ignores retired installation container IDs even if left in `treeSetup`. Verified with server `web-ui` and coordinator e2e tests, app unit tests (`policy`, `host-runtime`, `controls-model`, `dev-migration-wizard`), Chromium browser tests (`legacy-dev-controls`), typecheck, and lint.
