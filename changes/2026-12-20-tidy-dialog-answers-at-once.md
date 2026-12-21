### Fixes

- The tidy dialog closes, or shows the rows it skipped, as soon as its tidy has started, without waiting for the Host's answer. When another tidy was still settling, nothing is sent and the dialog stays as it was. While the rows it skipped are shown, it says Tidy is available again once the tidy just sent settles.
- While Tidy cannot decide, the dialog says why: a tidy still settling, the sidebar's Host or a named daemon offline, a filter, or a set-up, instead of always "Still loading".

## Maintenance review

Between the tidy dialog and the tidy runner: `onTidyApply` answers "started" or "busy" at once, from the shared count of tidies settling, and starts the run, whose own toast reports the Host's answer (an unexpected failure shows the save-failed message); and `tidyBlockedReason` words the readiness check's `tidyBlock`. Two rows in `tidy-dialog-model.test.ts`. Extended the "Folder sidebar tidy controls" inventory entry. README overview and onboarding are unchanged because the folder sidebar is not mounted yet.
