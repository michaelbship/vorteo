### Fixes

- A provider's own sign-in that nobody chose is checked again after 1, 5 and then every 15 minutes when its check failed, instead of staying out of use until Accounts is opened.
- An account switch that carries the thread's session fails, instead of opening a second session, when the session host may still be opening the carried one.

## Maintenance review

Group fixes from the second cache review. cli-A meets cli-B: a found sign-in's settled entry with a failed check (a timeout, or a Host that could not read the credential) is rechecked on cli-B's retry schedule, one catalogue refresh per failed entry, and keeps #760's Host credential fields so the grant's expiry also rechecks it; a definite sign-out stays settled. 78 meets switch-crash: a carried resume that ends with an unknown host outcome (the host may still be opening, or is not answering) now fails the switch, as switch-crash's rule asks, rather than falling back to a new session that could attach to the carried one under a recorded-context record. Covered by one snapshot-manager case and one profile-switch case, each failing before its fix. README overview and onboarding are unchanged.
