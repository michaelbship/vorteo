### Fixes

- A room's listener accepts only the room's own agent credential. A request there carrying any other credential, the Host's included, is refused before any route reads it.
- A daemon in gate mode reports Docker only when Docker's container marker file is present. A room unit given the gate value by mistake reports `other`, so the coordinator never saves its password on the Host, even when the room is also missing from the coordinator's configuration.
- A room installation's restart executor holds only the maintenance reviewed for a room (`ROOM_MAINTENANCE_REVIEW` in `room-maintenance.ts`). The compiler refuses a new executor member until it is classified there, and an unclassified member is dropped for a room at run time, so a new maintenance path is off for a room by default even when it needs no setting.
- The documents now say what the code does: the room's listener serves only under exactly `access.gateRoute.authority`, so the forwarder must send it as `Host`.

## Maintenance review

Updated the "Environment network gate" entry in `docs/vorteo-customizations.md` and the "Plain-systemd rooms" section of `docs/execution-installation.md`. Coordinator and daemon only; no wire change. Docker Dev always has its marker file, so Docker behaviour is unchanged. Host-only and Docker installations get their executor unchanged. App UI and README overview are unchanged. Source only; not installed, and no room has run.
