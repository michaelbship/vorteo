### Changed

- Settings › Profiles opens each profile in one editor: models in order of preference with their own effort and speed, one Permissions row for the whole profile, Node access and details. It replaces the list editor. Delete profile sits in the editor on desktop and phone and asks for confirmation in a dialog that names the profile.
- A profile saved before the permission level existed keeps its models' own permissions until the owner chooses a level; the row shows the tightest level they use today as a hint. Once a level is chosen, or the models change, saving writes the level and each model's launch mode. Saving only a name or details keeps every model exactly as stored. A model naming one account keeps that account.
- A model whose AI tool decides its own permissions says so by name ("Permissions set by OpenCode"); one no mode fits says it cannot run at this level, and Save stays off, naming that model.
- Availability in the profile details sits under Advanced, as in the per-provider form.

## Maintenance review

- App: the editor and flow screens, the Permissions row (`profile-permissions.ts`, words in one constant), the per-model Permissions select removed, the delete button, and the list client's preview, delete and three-argument save on the protocol's shared deletion schemas.
- Tests: the save rule and row state as one case table; the editor, list and details browser tests and the Settings › Profiles tests rewritten for the one editor (they run on macOS); the per-model Permissions step became a check for the profile-wide row. Inventory entry added; README overview and onboarding are unchanged.
- Inventory: the Node access entry says a chat-only profile gets no instructions to supervise workers (the fix is on the profile accounts commit).
