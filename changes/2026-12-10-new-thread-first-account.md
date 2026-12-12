### Features

- A brand-new install can start a thread straight away: with nothing used yet on this device, a new thread starts on the first account in the owner's account order, on that account's own default model and settings, and Send works without choosing anything. A device that has used a provider before keeps starting on it. A workspace default account sets the account; the remembered profile still comes first there, then that account's default profile.

### Known limitations

- first-account-without-order: with no saved account order, the first provider that can launch, in the Settings order, stands in for the first account in the order. Accepted because a brand-new install often has no order yet. To close: create the order when the first account connects.

### Test notes

- New unit tests cover the start rule, including the first run after an update (the last-used provider wins) and a removed profile. A first-session check on an isolated daemon with one mock account shows Send creating a thread.

## Maintenance review

Send now accepts a chosen, available account on its defaults as well as a saved profile; launching without a profile id was already supported. The start rule is a pure function shared by the composer's start effect and the Send check.
