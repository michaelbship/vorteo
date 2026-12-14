### Fixes

- Automatic no longer skips a Claude account for a standing profile's model when the only known limit is another model family's.
- A setup-token Claude account keeps a limit on the whole account when a model family's limit arrives after it; each stop lasts until its own reset.
- The Quotas card's Automatic preview no longer names an account that was switched off while the reply was being prepared.

## Maintenance review

Group fixes from the second group review. Automatic ranks a launch by the reading scoped to its model's family, which keeps every account-wide window, instead of falling back to the unscoped reading. The last-limit store no longer lets a family's stop end an earlier stop of the whole account, because two turns can fail at once. The usage reply validates the Automatic pick against the current switches after every await, previews again at most twice, and leaves out a pick that is still switched off. Covered by extending the Automatic standing-profile, last-limit store, setup-token and catalogue cases, each failing before its fix. README overview and onboarding are unchanged.
