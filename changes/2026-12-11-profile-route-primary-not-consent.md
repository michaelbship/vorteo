### Fixes

- The installation's primary connection no longer counts as the owner's choice when a profile launch might cost money. It is the account system threads (Factory, the Optimizer) start on, not consent to bill the owner's own threads. A gateway that is only the primary connection now waits like any unchosen gateway: "Pick Studio yourself to pay for it per use." The same holds for a metered Claude account that is the primary connection.

### Known limitations

- None new.

### Tests

- Session tests: an inherit profile on an unpicked gateway that is the primary connection, and a profile with models with the gateway as the primary connection, with Work and Home out or Home signed out. Each holds, and each failed on 6fed01567 first, where the launch ran on the gateway. The verdict table loses its three primary-connection rows with the field.

## Maintenance review

Launch path only: the route verdict and the facts reader drop the primary connection. Nothing new is stored in shared-settings state or the daemon config; no protocol change.
