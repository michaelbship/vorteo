### Fixes

- Picking an account in the profile menu and then pressing Activate, or a profile in the inline list, now counts as the owner's choice of that account, as "Use account defaults" already did; the launch keeps the account the owner picked.
- A retry from the workspace tab after the first agent failed keeps the owner's pick of account when it retries on that account.
- "Last used" now records the account and profile the daemon actually created, not the ones the composer asked for.
- The Profiles editor no longer overwrites another tab's change to the same profile: if the profile changed elsewhere since it was opened, Save says so and writes nothing, and "Load the latest version" starts again from that copy. An edit to a different profile elsewhere still saves on top as before. Save stays off until the owner edits.
- On a brand-new install with shared profiles, the first thread opens on the first account's own defaults, not on the default profile.
- "Edit details" in the Profiles editor saves only the profile-wide fields; it never rewrites the first model or stores an account id, and says so under the model fields it shows.
- A last-used value written by a later app is left as it is, not erased.

### Known limitations

- "Edit details" still shows the first model's fields; they are not saved there. (`details-edit-first-model`)

### Test notes

- New render tests: the draft controls on a first session with profiles present, and the shared profile list query, so options the app's query wrapper refuses fail in a test. Two editors on the same profile are driven in the browser, wide and phone, with a picture of the "changed elsewhere" state. What an "Edit details" save writes is now one function, tested on its own: a browser drive of the real profile page could not load its module mocks, so it was replaced by that unit test.
- The editor's browser tests now mount only once React Native reports the new width. The phone test "the list first, then one profile" failed on 8cba7b708 when it ran after a wide test, because the section chose its layout from the old width.

## Maintenance review

The app items of the profiles review of 8cba7b708 (S3, S4, S5, S6 client half, S8, S9, N12, the retry gap in N2, the app comments in N6), following the coordinator's fix plan. S6's client half already met the contract (409 means changed elsewhere; a 400 shows its sentence as is): a contract test is added and no code changes. The owner's-pick rule is in one small helper the menu's `apply` uses; the editor keeps the copy its draft started from and compares the latest copy of the same profile with it. The stale comments that said a workspace default account wins are corrected.
