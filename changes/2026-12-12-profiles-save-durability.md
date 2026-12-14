### Fixes

- A shared profile list save now answers "saved" only once both of its files hold it: the per-provider groups in `state.json` and the list in `library.json`. If either write fails, the coordinator puts both back and the save is refused with nothing changed (`profile_list_not_saved`). If it cannot put them back, the save answers that it is unfinished (`profile_save_unfinished`, 503), keeps its pending record, and later saves wait until the list is written. A confirmed save can therefore no longer be lost by a later save, a restart, or a rollback to a coordinator from before the list.

### Known limitations

- list-save-needs-list-file: while `library.json` cannot be written, list saves are refused; older-app saves still work.

## Maintenance review

Profile-save durability, following the debugging review of rounds 2 to 4: the list save in the coordinator profile service, its error mapping, and the `COMPAT(profileLibrary)` paragraph. One new optional error code, `profile_save_unfinished`, answered 503; older apps show its sentence like any save error. Tests: an eight-row case table in `profiles/library.test.ts` covering every write of a list save, each followed by a restart and by a rollback edit from a coordinator before the list; four rows failed before this change. Three earlier tests are re-based on the new rule and one that the table covers is removed. README overview and onboarding are unchanged.
