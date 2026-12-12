### Changes

- An account no longer has a default profile of its own. Pressing an account in a new thread, or opening a new thread on an account with no profile chosen, starts on the profile library's one default profile when it fits that account, else on the first profile that fits. The "default profile" rows for each account are gone from Settings › New workspace, and settings search no longer offers "Default profile". (The owner, 11 December, question 886d0ec6: drop them too.)
- "New threads open on" and the last-used rules are unchanged: the profile used last still wins whenever it applies.

### Known limitations

- Default profiles per account stored before this change stay in the app's settings and are ignored. (`account-default-profiles-ignored`)

### Rollback

- Nothing stored changes and nothing new is written. An older app still reads the stored default profiles per account and uses them as before.

## Maintenance review

App only. `providerDefaultProfile` (composer/agent-controls/index.tsx) and the inline account press (agent-profiles/environment-preset-menu.tsx) call `defaultProfile` without the stored per-account id, so the library's `isDefault` profile, then the first that fits, decides; the press no longer reads the app settings at all. The settings section loses the per-account rows (and the provider, daemon-config and profile reads they needed); the catalog loses `accounts.profiles.default` and `workspaces.newWorkspace.profile`. The stale doc comment above `withoutWorkspaceAccount` is removed (loose-ends `stale-workspace-account-doc-comment`). Tests: four cases in the mounted new-thread test (owner-account-pick), a render test of the settings section, and the catalog test's "Default profile" assertion.
