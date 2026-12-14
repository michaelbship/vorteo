### Security

- A plain-systemd room installation is refused at load unless its configuration sets `host.chats: "refused"`, so one forgotten setting can no longer leave chats running in the core unnoticed.
- A configuration whose Host runs no chats and which delivers full sign-in Claude accounts (`claudeHostRefresh`) is refused unless `claudeCoordinatorRefresh` is on, because no Host chat is left to renew those sign-ins.
- The coordinator's `host.chats` refusal now says it is an alarm: the Host unit's `PASEO_NO_CHATS` is what stops chats.

## Maintenance review

Closes N1, N2, N3 and N5 of the independent review of rooms C1. Updated the "Environment network gate" entry in `docs/vorteo-customizations.md` and the "Plain-systemd rooms" section of `docs/execution-installation.md`, which now also records N4 as a known limit: provider probes, usage sampling and terminals still run in the Host daemon. New tests: the configuration refusals (`config.test.ts`), the C1 wiring through a real daemon and the coordinator's connection (`bootstrap.smoke.test.ts`), and the reviewer's attack tests (`agent-manager.test.ts`, `server.e2e.test.ts`). No wire change. Installations without a room and without `host.chats` are unchanged. Source only; not installed, and no room has run.
