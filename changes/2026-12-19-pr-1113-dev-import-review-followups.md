### Maintenance

- Update the disposable Dev retirement end-to-end verification script and migration tests to cover conversation workspace retention and idempotent re-runs after removing folder-based workspace folding.

## Maintenance review

PR #1113 review follow-up: `scripts/manual/disposable-dev-retirement-e2e.mjs` still asserted the removed `cwd`-based workspace fold (`workspacesMatchedExisting === 1`, omitting `wks_dev_same_cwd`, and remapping `mappedLoaded.workspaceId` to `wks_host_demo`); it now asserts `workspacesMatchedExisting === 0`, verifies `wks_dev_same_cwd` is imported under the matched Host project `prj_host_demo`, and verifies the migrated conversation keeps `wks_dev_same_cwd`. `dev-migration.test.ts` now seeds conversations in both same-folder Dev workspaces (`wks_dev_demo` and `wks_dev_demo_2`) and verifies they retain their respective `workspaceId`s after startup apply and that a subsequent `migrate-data` rerun leaves `workspacesMigrated === 0` and `registryImportPending === false`. Dropped the now-unused `resolvedCwd` return property from `validateWorkspacePathsAtApply` in `dev-registry-import.migration.ts` and updated stale "folded" wording in `dev-migration-engine.ts` and `dev-migration-registries.ts`. No customizations inventory or README changes required. Not installed.
