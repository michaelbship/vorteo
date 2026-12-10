### Fixes

- `live-dev promote` and `sync` rebuild the built packages' declarations before the commit hook whenever a merge changes the plugin SDK, highlight, relay, the CLI or the server, not only the server. A merge that changed only the plugin SDK and a built-in plugin was refused because the plugins typechecked against stale declarations.

## Maintenance review

Live dev tooling only: the pre-commit declaration rebuild covers every package `build:server` builds. No product behaviour, README or inventory claim changes.
