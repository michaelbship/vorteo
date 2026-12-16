### Fixes

- Older connection lists can no longer add the retired container to the app. The maintenance client and coordinator refuse requests to start or continue container work. Pending key delivery points to migration.

## Maintenance review

- Preserved compatibility for inspection, stopping existing work and recovery. Verified that retired requests are refused before the coordinator connects to a daemon and that Host endpoint handling still works with paired installation data. A saved container stays offline after migration removes its descriptor.
