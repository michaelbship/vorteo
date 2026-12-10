### Improvements

- Add `systemdSystemService` Host service descriptor (restarting over WebSocket instead of `systemctl --user`), `container.runtime: "room"` (refusing Docker-only maintenance settings and omitting Docker Compose service control), and disable `dev-host-link.ts` credential writes into Host `hosts.json` for plain-systemd rooms (P3–P5).

## Maintenance review

Updated the "Environment network gate" entry in `docs/vorteo-customizations.md` to cover `systemdSystemService`, `container.runtime: "room"`, and disabled `dev-host-link` credential writes for rooms. Coordinator/server-only change; wire protocol, app UI, and README overview and onboarding are unchanged. Source only; not installed.
