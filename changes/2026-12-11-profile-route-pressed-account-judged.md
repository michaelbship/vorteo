### Fixes

- An account the owner pressed for a new thread is now judged first. If it is turned off, signed out or failing, the launch is refused with that cause and the account's name: "Studio is turned off.", "Studio is signed out.", "Studio has an error." This holds for profiles with models and for profiles with no model of their own, and for gateways and subscriptions alike. Before, a turned-off gateway read as "doesn't offer it", and a profile with no model could even start on it.
- An account removed since the draft opened is refused by name before the profile is resolved: "Work isn't available any more. Pick another account." Before, the owner saw "The selected workflow belongs to another account."
- A gateway the profile names is judged like a subscription in a hold, so it reads "is turned off" rather than "doesn't offer it".
- Nothing ever starts on another account in these cases. A pressed account whose catalog is only still loading is not refused; it launches unrouted, as today.

### Known limitations

- `KNOWN-LIMITATION(removed-account-named-by-id)`: a removed account has no label left on the daemon, so the refusal names it by its id: "The account you picked (gateway-account-…) isn't available any more. Pick another account." To close: the app sends the label it last showed, or the coordinator keeps the labels of removed accounts.

### Tests

- Session tests for a pressed gateway turned off (with and without a model), removed (both), and signed out. Each failed on the previous commit first, where they read "doesn't offer it", launched, or "belongs to another account".

## Maintenance review

Launch path only: create.ts checks the account is still configured before resolving the profile; the route judges a pressed account first. Nothing new is stored; no protocol change.
