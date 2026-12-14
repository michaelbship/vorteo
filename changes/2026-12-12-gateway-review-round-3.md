### Fixes

- The owner's gateway Test refuses a body that is not valid JSON with 400 and logs nothing, so a typed key in a malformed request never reaches the coordinator log.
- A plain-http gateway's host joins `NO_PROXY` and `no_proxy` at launch, so a proxy the daemon inherited does not see its key in a gateway thread. The daemon's own model list and the owner's Test still use an inherited proxy for a plain-http gateway on another machine, which the owner's plain-http opt-in covers.
- The double-fault pause warning says to fix the cause first and to restore only the moved copy from that incident.

### Maintenance

- The real Claude Code gateway test (`gateway-real-cli.local.e2e.test.ts`) is no longer part of the unit run; nothing in CI or the release scripts runs it, so it runs by hand in `packages/server` with `VORTEO_REQUIRE_REAL_CLAUDE=1 npm run test:integration:local`. It points `HOME` and the XDG folders at scratch and checks for no connections to a recording proxy.

### Known limitations

- `gateway-posix-only`: gateway accounts work on macOS and Linux only.
- `gateway-key-helper-readable` now also names TLS overrides and the helper cache a repository's settings could set. The providers guide says Dev agents can read a gateway's key, and that excluding the gateway from Dev keeps it out; the delivery guide's rollback plans name the gateway step.

## Maintenance review

Fixes from the independent security review of the gateway port and the earlier reviewer's wording nit. Tests: the malformed Test body (`server.e2e.test.ts`, failing before the guard) and the proxy exclusion (`gateway-launch-argv.test.ts`, failing before the change). The renamed real-program test was not run here, by rule; `vitest list` confirms the unit run no longer includes it. The providers guide, the installation guide, the delivery guide and the change notes describe the changes; the README is unchanged.
