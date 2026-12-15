### Fixes

- An upgrade from a terminal no longer stops after building the release on an installation whose Dev container the installer never deployed. Such an installation's record holds no Dev deployment folder, and the Dev build step failed with "The path argument must be of type string". The upgrade now leaves that Dev exactly as it is, as the coordinator already does.

## Maintenance review

- Scope covers `scripts/installer/dev-participation.mjs` and one case in `scripts/installer/upgrade.test.mjs`. Found on an owner installation during its first terminal upgrade; nothing had been switched when it stopped.
