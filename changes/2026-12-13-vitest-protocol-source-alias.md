### Fixes

- Resolve `@getpaseo/protocol/*` subpaths from TypeScript source in the root Vitest config so clean installer test runs work without prebuilding protocol `dist`.

## Maintenance review

Test configuration only (`vitest.config.ts`). No shipped runtime behavior, README, or customization inventory changes; `scripts/installer/upgrade.test.mjs` keeps its full `InstallationRestarts` recovery and `readLabInstallerConflict` assertions.
