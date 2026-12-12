### Changes

- An account now starts on the profile list's one default only when that profile fits the account; otherwise on the first profile that fits, in the list's order. Before, an account of another provider type (a Codex account while the default is a Claude profile, say) started on that type's own hidden default, which the profile editor neither shows nor lets you change. This applies to pressing an account in a new thread and to a new thread on an account with no profile chosen. (Review S1 of the per-account default drop, 11 December; the owner was told there is one default profile.)

### Known limitations

- The new-thread draft reads the profile list through owner access. While owner access is locked, an account starts on the first profile that fits, in the list's order, not on the list's default even when it fits. (`account-default-needs-owner-access`)

### Rollback

- Nothing stored changes. Each provider type's stored default (`defaultWorkflowId` in the per-provider groups) stays as it is, so an older build after a rollback starts accounts on those as before.

## Maintenance review

App only. `libraryStartProfile` (agent-profiles/internal/default-profile.ts) replaces `defaultProfile` in `providerDefaultProfile` (composer/agent-controls/index.tsx) and the inline account press (agent-profiles/environment-preset-menu.tsx); it never reads a row's `isDefault`. The list comes from `useLibraryStart` (execution-installation/library-start.ts), which reads the owner route once, shares the Settings list's query key, and does not poll; the route's request code moved to execution-installation/profile-library-request.ts (re-exported from profile-library.ts) so the draft does not import owner access and the installation panel. Left alone, as a different decision: `selectLaunch` (server/src/server/system-project/launch-selection.ts:101-110) still starts the System project's own agents on their type's group default, and the older per-provider Settings section (agent-profiles/settings/agent-profiles-section.tsx:183) still shows each group's default.
