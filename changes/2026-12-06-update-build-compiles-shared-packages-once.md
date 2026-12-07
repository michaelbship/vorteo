### Maintenance

- Installing an update from Settings builds the Host release about 25 seconds sooner. The build compiled the protocol, relay, client, highlight and plugin packages twice; it now compiles them once. The built release is unchanged.

## Maintenance review

The approved Host update builder follows `build:server` with `build:app-deps:after-server` when the source has it, and keeps `build:app-deps` for source that does not. The lab self-update and Dev source builds already compile once and are unchanged. Updated the installation update workflows entry and the Host release dependencies guide. README overview and onboarding are unchanged.
