### Maintenance

- Clarified when a waiting agent instruction change becomes usable again, and told agents how to tell that their request went stale.

## Maintenance review

Fixes from an independent review of the stale-by-text change. One compatibility tag, `COMPAT(instructionStaleFlag)`, now sits only on the app's fallback to comparing revisions, with a removal date; the protocol field and the coordinator's owner view are permanent and carry plain comments. The comment on the loop that marks other waiting requests stale after an apply now gives its real reason: a change back made by applying another request never revives them. The inventory and the first change note now say that only an edit the owner undoes in Settings makes a request current again. The installation-maintenance skill tells agents that `instructions-status` keeps showing pending for a stale request and to compare `read-instructions` with the text they wrote against. `ownerView()` hashes the current instructions once per view instead of once per request. One test case (only pending requests are reported stale) is folded into the owner-view case. No behaviour changes. README overview and onboarding are unchanged. Not installed.
