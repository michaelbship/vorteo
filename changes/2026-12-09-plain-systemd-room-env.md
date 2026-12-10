### Improvements

- Centralize `PASEO_NETWORK_MODE` environment classification in `execution-installation/network-mode.ts` and support plain-systemd non-Docker rooms (`PASEO_NETWORK_MODE=room`) as non-Host environments without requiring `/.dockerenv`, accepting loopback coordinator routes while keeping `host.docker.internal` restricted to Docker `gate` mode.

## Maintenance review

Updated the "Environment network gate" entry in `docs/vorteo-customizations.md` to document `PASEO_NETWORK_MODE=room` for plain-systemd non-Docker rooms alongside Docker `gate` mode. Daemon and server-only change; wire protocol, app UI, and README overview and onboarding are unchanged. Source only; not installed.
