### Fixes

- On an installation daemon, a profile launch is routed only to accounts the installation binds for that daemon. The daemon's own built-in provider entries (Claude, Codex and others) sit in its account order but are never bound. A launch could fall through to one of them and be refused with "The provider needs a unique shared catalog binding in this environment.". They no longer count as subscriptions, so they can't block a gateway either. A standalone daemon (no installation) routes over every account, as before.
- An unnamed gateway still loading no longer leaves the launch unrouted while a subscription of its type is set up; under the literal gateway rule it could never run unchosen. The launch waits and says how to use the gateway on purpose ("Pick Studio yourself to pay for it per use."). With no subscription of the type, a loading gateway still leaves the launch unrouted, as before.

### Known limitations

- None new.

### Tests

- Session tests through installation admission: an unbound built-in entry, ready in the daemon's settings and catalog, is never routed to, and signed-out subscriptions hold. On the previous head this failed with the gate's exact error. A standalone daemon still routes to such an entry. A loading gateway beside a configured subscription holds with the pick hint (it launched unrouted before). The older loading-gateway test is updated to the literal rule, with the kept no-subscription case added.

## Maintenance review

Launch path only: the route facts take the installation's bound accounts from the settings-admission read routing already makes for project exclusions. Nothing new is stored; no protocol change.
