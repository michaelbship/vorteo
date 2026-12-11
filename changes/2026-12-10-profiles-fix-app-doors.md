### Fixes

- "Edit details" now saves only the profile-wide fields the owner changed. It used to write every field with the page's default, so a profile that had none gained an empty nickname and instructions and a pinned limit of 2 workers; a field left alone now keeps what it had, an absent one stays absent, and a cleared one is removed.

### Test notes

- The owner's pick of account is now tested at the door the app uses: the real new-thread draft, its inline profile menu and the workspace tab's own create request. An account press, a profile pressed after its account and "Use account defaults" send the pick; an account the start rule filled in and a profile pressed on it do not.
- "Edit details" is now driven on the real profile page: a rename on a multi-model profile and a "When to use" change on a profile whose first entry inherits leave every model entry byte for byte as it was and store no account id.
- The test stubs for lucide-react-native and react-native-unistyles now cover every icon and every theme colour the app uses, generated from the app; two unit tests fail, naming what is missing, when they fall behind.
- The phone picture of the "changed elsewhere" state shows one editor at phone width.

## Maintenance review

One product fix, in "Edit details" (a save compares each profile-wide field with the page's own starting value and writes only those that differ); and one export: the workspace tab's create-request function, so the mounted test sends the real request. The rest is tests, test stubs and a script. The two stub guards replace fixes one missing name at a time; the icon list is regenerated with scripts/lucide-stub-names.mjs --write, and the theme test prints the missing keys with the real theme's values. In a new-thread draft the profile menu is inline, so "Activate Profile" (running agents only) is not an entry point for the owner's pick.
