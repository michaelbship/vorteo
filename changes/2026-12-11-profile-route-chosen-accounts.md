### Fixes

- A model gateway nobody chose no longer runs a profile while a subscription of its provider type is set up, even when that subscription lacks the model. The launch waits: "Opus: Work doesn't offer it; Studio is pay-per-use. Pick Studio yourself to pay for it per use." With no subscription of the type, the gateway runs as before.
- The same rule now covers a profile with no model of its own: on a gateway nobody chose, the launch waits and says how to pay on purpose ("Plain runs on the account's own model. Studio is pay-per-use. Pick Studio yourself…"). Every other launch of such a profile starts as it does today.
- The installation's primary connection counts as the owner's choice, like a press or the profile naming the account.
- Routing never sends a new thread to an account the project excludes; it is skipped ("is excluded by this project"). A project that excludes every subscription of a type leaves the gateway it allows, which runs. An excluded profile, or an excluded account the owner pressed, is refused with the project's own message, before routing reads anything.

### Known limitations

- None new.

### Tests

- Session tests at the door for each rule: an inherit profile on an unpicked gateway (holds), picked (runs), primary connection on the gateway (runs) or on a subscription (holds); a profile with models on the gateway picked (runs) and filled in (a subscription runs); a flagged account staying put and holding when out; project exclusions through installation admission (skip, all subscriptions excluded, a pressed excluded account, an excluded profile with no route read). Verdict rows for the primary connection and exclusions. Each behaviour change failed on 463e37ac2 first; the primary-connection guard failed with its exception removed.

## Maintenance review

Launch path only: the route facts (subscription types, project exclusions, the primary connection) and the resolver's verdict. The project exclusions are read through the same installation settings admission the launch check uses. The account-order mover is untouched. Nothing new is stored in shared-settings state or the daemon config; no protocol change.
