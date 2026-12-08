### Fixes

- The "You ran" row for a `!` command draws the command in the code font. The app-wide interface font had drawn it there, where `--short` could read as a dash and a capital I looks like a lowercase l.

## Maintenance review

Interface only; no daemon install. The tool call row takes an optional `secondaryLabelIsCode`, set only for the daemon's owner command record (`owner_command` with `metadata.ownerCommand`), the rule that names the row "You ran". The row's command, its web shimmer and its native shimmer mask use the code font, and the code-surface marker keeps the app-wide interface font off it. Shell rows for an agent's own commands are unchanged. The prop has no default value, which keeps the badge within the lint complexity limit on the combined branch. Updated the owner command entry under Projects, devices and interface. No test: a font is not asserted under the testing budget; checked in a browser before and after. README overview and onboarding are unchanged.
