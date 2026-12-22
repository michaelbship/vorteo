### Maintenance

- Code tidy-up: the merged pull request rule's "working or waiting" check takes one named state object instead of an optional flag.

## Maintenance review

`isWorkingOrWaiting(record, live, hasInFlightRun = false)` took an optional boolean as its third positional argument, which the coding standards ask to avoid. It now takes `(record, { live, hasInFlightRun })`, with both fields required. Behaviour is unchanged, and the existing rows cover it. The inventory entry is unchanged because behaviour is unchanged. README overview and onboarding are unchanged.
