### Changes

- A workspace no longer has a default account. A new thread follows the account order and "New threads open on" as everywhere else; the Default account setting is gone from Settings, New workspace, and from settings search. The default environment and each account's default profile stay. (The owner, 11 December: the per-workspace account default is vestigial.)
- The remembered pay-per-use account is now the owner's recorded choice ("run-on-gateway"), no longer a pending decision; nothing changes in how it behaves.

### Known limitations

- A default account stored before this change stays in the app's settings and is ignored. (`workspace-default-account-ignored`)

### Rollback

- Nothing stored changes and nothing new is written. An older app still reads a stored default account and uses it as before.

## Maintenance review

App only: the draft controls no longer read `workspaceDefaults.account` (a stored one is kept, untouched, for older builds), the settings section no longer offers it, and standing-account.ts loses the workspace-default switch and reason. The workspace default account is an app setting in the app's own storage (`@paseo:app-settings`); no server, protocol, Factory, schedule, MCP, CLI, lead-launch or import code reads it. The settings catalog also gains the missing entry for "New threads open on" (added with profiles without one; the catalog test already failed on 915e05e63 for it). Tests: the mounted new-thread test's workspace-default cases now assert that a stored one is ignored, and a render test of the settings section shows no Default account.
