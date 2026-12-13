### Features

- Added generic multi-account support across the plugin SDK, protocol, daemon lifecycle, installation settings sync, and Settings UI so any built-in or plugin provider can opt into additional managed accounts without per-provider core boilerplate.
- Adopted generic multi-account support in the built-in Antigravity plugin (`plugins/antigravity-provider`) using isolated `HOME` directories with safe dotfile symlinks (`bootstrapIsolatedHome`), file-based OAuth token storage, dual-version CLI sign-in (`agy acp --login` and `agy login --no-browser`), and per-account usage tracking.

## Maintenance review

Reviewed existing Claude, Codex, and Gateway account creation, upgrade, Host-to-Dev token refresh, removal, quota-gate, and browser E2E paths; all legacy paths remain intact with zero behavior changes. Verified `@getpaseo/protocol`, `@getpaseo/plugin`, `@getpaseo/client`, `@getpaseo/server`, `@getpaseo/cli`, `@getpaseo/app`, and `@getpaseo/builtin-plugins` builds, typechecks, plugin IPC tests, and Chromium browser suites.
