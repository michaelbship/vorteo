### Fixes

- Keep recorded quota history across Host updates. Each update used to erase it, so the quota charts never showed more than the time since the last update.

## Maintenance review

Quota usage history: a daemon worker stopped before its first usage reading saved its empty, never loaded history over `provider-usage-history.json` on shutdown. A Host source update starts and stops such a worker within seconds, so every update erased the eight days the file is meant to keep. `ProviderUsageHistory.flush` now writes only after the file has been loaded and only when samples were recorded since the last save, and a failed save is retried on the next one. A file that cannot be read or parsed is logged instead of being silently treated as a first run. The restart case in the usage service test gained a worker stopped before its first reading; it fails on the previous commit. History already erased is not recovered, and the update that installs this fix can erase it once more if the short-lived worker still runs the previous build. README unchanged. Not installed.
