### Maintenance

- Kept the agent and workspace changes that arrive while a server's full directory refresh waits to be saved, for a server whose stored directory the replica cache no longer trusts (cleared for space, changed by another tab, or stored by an older build), so the next save stores them with the refresh instead of dropping them while still saving the newer position, which left the next reload trusting a position ahead of the saved list and never fetching the missed changes again.

## Maintenance review

Client-only change to the replica cache's save path; no protocol, daemon or stored format change. The feature inventory, README overview and onboarding are unchanged.
