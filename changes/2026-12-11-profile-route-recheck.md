### Fixes

- A profile no longer starts on a model gateway the owner did not choose just because the Claude subscription is signed out, failing or turned off. A subscription counts whether or not it is ready now. The launch waits and says what is wrong ("Home is signed out", "Home has an error", "Home is turned off") and that the gateway can be used by picking it. A gateway still runs unchosen when no subscription of that provider type is set up, or when a ready subscription's catalog does not offer the model.
- A metered Claude account (extra usage on, a setup-token sign-in without the extra-usage detail, an API key) whose usage is unknown is now a last resort. It is used only when no other account can run any of the profile's models, after a nearly-out plan. It never runs ahead of an account with known room.

### Known limitations

- `KNOWN-LIMITATION(profile-route-unknown-usage-eligible)` now names the case that remains: after a restart, with every other account out, a launch can land on a metered account whose usage Vorteo has not read yet, and spend extra usage.

### Tests

- Launch tests for a signed-out, failing and turned-off subscription beside a gateway (each holds, naming the subscription and the gateway), the owner picking the gateway (it runs), and no subscription at all (the gateway runs). Verdict table rows and resolver tests for metered accounts with unknown usage. Each new test that changes behaviour failed on b83e25ed2 first.
- A session test where the profile list reaches routing only through installation admission (a loopback coordinator read by the real admission readers). It fails when admission carries no list.

## Maintenance review

Launch path only: the profile route facts, the resolver's verdict and last-resort order, and the hold text. The account-order mover is untouched. Nothing new is stored in shared-settings state or the daemon config; no protocol change.
