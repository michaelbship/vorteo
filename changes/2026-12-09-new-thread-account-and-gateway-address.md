### Changes

- New threads open on the account you used last, as before. Settings › General › New workspace › "New threads open on" adds "Last used subscription", which skips a model gateway used since the last subscription account, because a gateway is usually paid per use. An account chosen explicitly for a new thread still takes precedence.
- A saved model gateway's address and HTTP permission can no longer be changed in place. Remove the gateway and add it again with the new address.

### Known limitations

- `gateway-pay-per-use-detection`: only `gateway-account-*` ids count as pay-per-use for "Last used subscription"; a gateway entry hand-written under another id, or an API-key account, counts as a subscription.
- `gateway-address-immutable`: a saved gateway's address and HTTP permission cannot be edited; the old-key withdrawal and rebind exist only in the authority and its tests.

## Maintenance review

The owner decided on 9 December that the starting account is a setting. Michael then chose "Last used overall" as its default on 9 December, which keeps today's behaviour; "Last used subscription" is there for anyone who wants paid gateways never to become the default. A saved choice always wins, and an install with no saved choice gets "Last used overall". The candidate has no subscription versus pay-per-use classification yet, so a gateway account (the daemon names every one it creates `gateway-account-<creation id>`) is pay-per-use and every other account keeps its earlier treatment; a gateway entry written by hand into `config.json` under another id is not recognised. The setting and the last subscription account are kept in the app's local storage under their own key, `@paseo:new-thread-provider`, not in the new-thread preferences object: an older app parses that object strictly, would discard all of it over an unknown key and then save over it. The record also notes the last account it was saved beside, so a subscription account recorded before an older app opened a thread elsewhere is dropped rather than reused. A pre-release build that kept both fields in the main object is migrated on first read. Preferences saved earlier read as before.

The address restriction stands in for the planned move. Moving an address needs the old key withdrawn from every environment before the existing binding is rebound; the authority's withdrawal gate exists, but nothing connects it to the rebind path yet, and the daemon refuses a binding replay with a different address. The owner settings update therefore refuses any change to a saved gateway's address, HTTP permission or creation id with reason `gateway-address`. Renaming still works, as does removing the gateway and adding a new one. README overview and onboarding are unchanged.
