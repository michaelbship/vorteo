### Fixes

- An upgrade now refreshes the native preview broker when the coordinator's broker record points at code from a release the installation no longer runs. Before, any recorded broker folder was skipped without a word, so a broker could stay on old code and the app kept "Delete stopped previews" disabled.
- Every upgrade names each preview broker it found and what happened to it, with the folder, the reason and the next step. Brokers that were not brought to the release are repeated in the installer's last line.
- A refreshed broker is called refreshed only after its status file reports the release's capabilities, within 30 seconds. A broker that does not report is a warning and never fails the upgrade.
- A native broker whose daemon CLI still ran through a Host release link the installation abandoned, as the conversion from Host source updates left it, is repointed to the current link in its configuration and channel marker.
- The Dev container's broker is reported as serving the legacy Dev container and left alone. It no longer shares the native broker's fate when one record names both.
- The broker's ledger is copied into the refresh backup folder before newer broker code first runs.

## Maintenance review

Scope covers `scripts/lib/refresh-installed-companions.mjs`, `docker/tailscale/refresh_broker_consumers.py`, the installer upgrade's Host, coordinator and finish steps, and the Lab update's attention check. Coordinator pins (`previewBrokerDeployment`, `previewBroker`) are never edited or removed; a pin holds a broker only while its worker is inside the installed Host release or the running coordinator release. The refresher changes `host-config.json` only to repoint an abandoned in-installation CLI link. No wire schema changed. Tests extend the existing companion and installer upgrade suites with the reported installation's shape. `docs/preview-broker-maintenance.md` and `docs/execution-installation.md` describe the rule. README overview and onboarding are unchanged.
