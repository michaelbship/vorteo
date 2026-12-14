### Changes

- Dropped the vestigial per-workspace default account and per-account default profiles from Settings > New workspace and settings search (adding the missing search entry for "New threads open on"). Stored values stay untouched in browser settings for rollback safety and are ignored here.
- Pressing an account in a new thread, or starting a draft on an account with no profile chosen, now uses the shared profile list's one `defaultProfileId` when it fits that account, or else the first fitting profile in the list's order (`libraryStartProfile` via `useLibraryStart`), never a hidden per-provider group default.

### Known limitations

- Stored `workspaceDefaults.account` and `workspaceDefaults.profilesByAccount` values remain untouched in app settings and are ignored (`workspace-default-account-ignored`, `account-default-profiles-ignored`).
- While owner access is locked, the new-thread draft cannot read the shared profile list and starts an account on the first fitting profile in list order rather than the list's default (`account-default-needs-owner-access`).

## Maintenance review

App only (`standing-account.ts`, `default-profile.ts`, `library-start.ts`, `environment-preset-menu.tsx`, `composer/agent-controls/index.tsx`, `workspace-defaults-section.tsx`, `settings-catalog/catalog.ts`, and unit/browser tests). No wire, daemon, or stored-schema changes.
