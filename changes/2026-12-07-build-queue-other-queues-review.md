### Fixes

- A refused private heavy-jobs settings file now shows its reason in the Build queue card instead of hiding the card.
- The status file named in the settings must belong to the daemon's user, like the settings file.
- A budget with no cores draws no capacity bar, and a hold time no clock can show is not displayed; the daemon refuses budget and hold times out of range.

## Maintenance review

Second independent review of the Build queue's private-queue part. Tests: the settings-file case now checks that a group-writable settings file and a group-writable named status file are both reported as refused files, and a model case covers zero cores and an impossible hold time; each failed first. The processor-budget browser test is removed under the testing budget; the model test covers the budget view. The inventory entry and the development guide are updated. README overview and onboarding are unchanged. Not installed.
