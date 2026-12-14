### Features

- Settings, under New workspace, gains **New threads open on**: the account used last overall (the default) or the subscription account used last, which skips a model gateway because a gateway is paid per use.

### Fixes

- While saved model gateways are paused because their definitions file could not be read at start, Settings says so under Model gateways, with what to do and where the coordinator log names the moved file, and turns **Add model gateway** off until then. The notice keeps showing after saves and while the Host is disconnected.
- On a phone, the Model gateways title no longer truncates: its button takes its own row.

## Maintenance review

The coordinator answers a gateway-aware owner settings read or save with a response header while gateways are paused; nothing is stored, so rollback needs nothing. The header is recorded in `docs/protocol-compatibility.md`, and the `gateway-unavailable-no-settings-notice` limitation is closed in source and in the installation guide. The new-thread choice is a device preference with its own storage key; only accounts the daemon creates as gateways (`gateway-account-*`) count as paid per use (`KNOWN-LIMITATION(gateway-pay-per-use-detection)`). The customizations inventory describes both; the README is unchanged.
