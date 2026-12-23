### Fixes

- On a Host that files threads in folders, archiving an empty directory record from the Directories page asks the Host to check, under the record's lock, that it is still empty. If a thread arrived meanwhile, the page says the directory changed instead of archiving it.

## Maintenance review

The Directories page sends the client's `requireEmpty` argument when it archives an empty record. `archiveOutcome` reads the Host's `record_not_empty` refusal as a changed directory. Two rows in `merge-plan.test.ts`. The inventory's Directories entry is unchanged in scope; the "Archive a record only while it is empty" entry no longer says there is no interface yet and names the Directories page as its caller. README overview and onboarding are unchanged because the folder sidebar is not mounted yet.
