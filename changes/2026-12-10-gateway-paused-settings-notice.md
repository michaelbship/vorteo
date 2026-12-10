### Features

- While saved model gateways are paused, because their settings file could not be read when Vorteo started, Settings → Providers now says so under "Model gateways". It explains in plain words how to bring them back, and that their keys are still in place. "Add model gateway" is turned off meanwhile, with its reason in the notice, which shows in full at every width, so a phone shows it too.

### Fixes

- The known limitation `gateway-unavailable-no-settings-notice` is closed.
- The notice tells the owner to restore the moved file the coordinator log names (normally `gateway-definitions.json.unreadable`), not a fixed name: when an older copy was never archived, the new one is `gateway-definitions.json.unreadable-<time>`, and restoring the older one would lose every gateway change since. It asks to fix the cause the log names, not only permissions.
- A settings save's answer carries the paused signal too, so the notice no longer disappears, and "Add model gateway" no longer comes back, for a few seconds after a save.
- The notice shows while the Host is not connected as well; adding a gateway stays off.
- On a phone, the "Model gateways" section title no longer truncates beside its button: the button takes its own row under the title, as "Add provider" does.

### Test notes

- `server.e2e.test.ts`: only a gateway-aware settings reader gets the paused header. An older client gets the same body without it, and the header goes away when the gateways are no longer paused.
- `managed-gateway-adapter.test.ts`: the header counts only beside the gateway capability.
- The Settings notice was captured with and without the header, at wide and phone width, from the browser fixture outside the repository; see the gateway-notice progress notes.

## Maintenance review

A response header, `X-Vorteo-Gateway-Definitions-Unavailable: 1`, on the owner settings read for aware clients, marked `COMPAT(gatewayDefinitionsPaused)` and described in `docs/protocol-compatibility.md`. No body field, no stored state and no daemon change, so upgrade and rollback need nothing. README overview and onboarding are unchanged.
