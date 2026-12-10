### Fixes

- A plain-systemd room is no longer protected by one coordinator setting alone. Each daemon reports what it runs as (`server_info.environmentRuntime`), the coordinator refuses an environment whose report disagrees with `container.runtime`, and Dev is saved as a connected host on the Host only when its daemon reports a Docker container.
- A room accepts only settings reviewed for a room, so Docker maintenance added later is refused for a room by default. Upgrades never count a room as a Dev they rebuild.
- A room's installation requests are served on a loopback listener of its own (`access.gateRoute.roomListenPort`), for agent routes only, and never as the local owner.
- Only an unset or empty `PASEO_NETWORK_MODE` is the Host. A blank, padded or unknown value is a non-Host environment again.
- The Dev host link's unused `enabled` switch is removed.

## Maintenance review

Updated the "Environment network gate" entry in `docs/vorteo-customizations.md` and added "Plain-systemd rooms" to `docs/execution-installation.md`. Daemon and coordinator change with one new optional wire field, `server_info.environmentRuntime`; older apps and daemons parse and omit it. A Docker Dev daemon from before this change is not re-saved as a connected host until it is updated; its existing entry keeps working. App UI and README overview are unchanged. Source only; not installed, and no room has run.
