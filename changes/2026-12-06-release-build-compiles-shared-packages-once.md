### Maintenance

- Installing or upgrading from the installer builds the Host release about a minute sooner. The build compiled the protocol, relay, client, highlight and plugin packages three times; it now compiles them once. The built release is unchanged.

## Maintenance review

The installer's Host release build follows `build:server` with `build:app-deps:after-server` and `build:daemon-web-ui:after-app-deps`, and keeps `build:app-deps` and `build:daemon-web-ui` for releases that lack them. Every other caller of the standalone scripts is unchanged. Updated the installer upgrade entry and the Host release dependencies guide. README overview and onboarding are unchanged.
