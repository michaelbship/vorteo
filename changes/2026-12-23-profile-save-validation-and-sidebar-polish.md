### Fixes

- Profile library saves no longer fail with "Choose an existing worker with an explicit model and no worker team." when a supervisor's worker profile inherits its provider's default model.

### Improvements

- Reorganized the profile settings page into an inline layout with Models before Permissions, Make default beside Save changes, toast save errors, and a single selectable card for Nodes, and moved the Accounts info tip and Add provider / Add model gateway actions onto the Accounts title row.
- Polished classic sidebar themes with 1.1x font scaling, downward skeleton-to-loaded reveal animation, hover accordion arrows, theme-accent project icons, context-aware Expand/Collapse actions, a bottom maintenance footer for folder tidy notices, and folder contents hover previews in both the expanded list and compact rail.

## Maintenance review

`validateProviderPreferences` in `packages/server/src/server/agent/provider-preferences/validation.ts` now inserts `libraryProfiles` before resolved `sharedProfiles` so raw list entries with unset inherited models do not shadow resolved definitions, and falls back to `preferences.providers[provider].defaults.model` for library-only workers. Regression coverage added in `packages/server/src/server/execution-installation/profiles/service.test.ts`. App changes are limited to `packages/app` sidebar, appearance, settings header, folder rail, and profile editor views and tests. No protocol or stored data schema changes.
