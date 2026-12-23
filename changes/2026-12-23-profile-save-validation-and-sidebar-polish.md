### Fixes

- Profile library saves no longer fail with "Choose an existing worker with an explicit model and no worker team." when a supervisor's worker profile inherits its provider's default model.

### Improvements

- Reorganized the profile settings page into an inline layout with Models before Permissions, Make default beside Save changes, toast save errors, and a single selectable card for Nodes; moved the Accounts info tip and Add provider / Add model gateway actions onto the Accounts title row; and showed each connected account's sign-in email on the Accounts page.
- Polished classic sidebar themes with 1.1x font scaling, downward skeleton-to-loaded reveal animation, hover accordion arrows, theme-accent project icons, single-icon profile selector, fading hover row action menus, context-aware Expand/Collapse actions, right-click Unpin on pinned items, folder-style folding and focusing for parent threads, bare `/` search shortcut outside text fields, a bottom maintenance footer for folder tidy notices, skills card count only when expanded, and folder contents hover previews in both the expanded list and compact rail.

## Maintenance review

`validateProviderPreferences` in `packages/server/src/server/agent/provider-preferences/validation.ts` now inserts `libraryProfiles` before resolved `sharedProfiles` so raw list entries with unset inherited models do not shadow resolved definitions, and falls back to `preferences.providers[provider].defaults.model` for library-only workers. Regression coverage added in `packages/server/src/server/execution-installation/profiles/service.test.ts`. App changes are limited to `packages/app` sidebar, appearance, settings, folder rail, keyboard shortcut, and profile editor views and tests (including adding `useOptionalToast` to the toast mock in `profiles-on-installation.browser.test.tsx`). No protocol or stored data schema changes.
