### Improvements

- Keep recent rehearsal decisions readable after restart and scope lease comments to their assigned issue.
- Pause verified local issue runners and release confirmed leases. Recheck the selected project mode and repository settings before resuming.

## Maintenance review

The optional observation history extends the existing Lean view. An older daemon can omit the field.
Runner recovery keeps a private checkout restricted if the workspace registry is unreadable, including when the daemon home is a symlink.
