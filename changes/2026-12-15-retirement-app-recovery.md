### Fixes

- Corrected app checks for Host sign-in, startup diagnostics and migration guidance. Update tests now verify that declining cancellation or deferral leaves the installation unchanged.

## Maintenance review

Only test coverage changed. The app still requires confirmation for cancellation and legacy container deferral. The installer command, migration assistant and recovery controls are unchanged.
