### Fixes

- After an upgrade that left the launched executable unchanged, the daemon could keep reporting a provider's old version, which gates model choices and the CLI upgrade banner, for up to five minutes. A changed script or other file a provider `command` passes by absolute path, such as `cli.js` in `node /path/cli.js`, is now seen on the next check. A version that a volta, mise or asdf shim selects through its own configuration is seen within a minute, now the recheck for version output.

## Maintenance review

Daemon version-output reuse only, with no wire, settings or diagnostic-report change; the feature inventory, README overview and onboarding are unchanged.
