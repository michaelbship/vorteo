### Fixes

- Eliminated silent browser startup crashes (`Cannot read properties of undefined (reading '_zod')`) caused by stale generated protocol AOT validators after git merges or branch switches.
- `generate-validation-aot.mjs` now resolves `ws-outbound-schema-metadata.ts` schemas by explicit message tag instead of positional array index and asserts at startup that runtime protocol tags match generated validators.
- `watch-validation-aot.mjs` and `ensure-fresh-declarations.mjs` now detect missing or stale AOT validator files at startup, and `live-dev-server.mjs` synchronously rebuilds stale `protocol`, `client`, and `plugin` declarations before starting watchers and Metro.

## Maintenance review

Covered `watch-validation-aot.mjs`, `ensure-fresh-declarations.mjs`, `generate-validation-aot.mjs`, and `live-dev-server.mjs` with regression tests and verified full `protocol` AOT regeneration, `server`/`web-ui` builds, and live Rapid browser boot.
