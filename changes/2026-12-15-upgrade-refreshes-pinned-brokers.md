### Fixes

- An upgrade now refreshes the native preview broker when the coordinator's `previewBrokerDeployment` record points at code from a release the installation no longer runs. Before, any recorded broker folder was skipped without a word, so a broker could stay on old code and the app kept "Delete stopped previews" disabled.
- A reviewed consumer deployment now decides a broker's files only until the next upgrade. The coordinator requires the record's code to sit in one release folder, so after an installer upgrade moves the Host and the coordinator every `previewBrokerDeployment` record is stale and the upgrade refreshes its native broker. A `previewBroker` record always holds its brokers, because the coordinator checks the installed files against its digests when the owner releases a stopped preview.
- Every upgrade names each preview broker it found and what happened to it, with the folder, the reason and the next step. Brokers that were not brought to the release are repeated in the installer's last line. The Dev container's broker is named once, as information, and left alone.
- A refreshed broker is called refreshed only after its status file reports the release's capabilities, within 30 seconds. A broker that does not report is a warning and never fails the upgrade.
- A native broker whose daemon CLI still ran through a Host release link the installation abandoned, as the conversion from Host source updates left it, is repointed to the current link in its configuration and channel marker. A broker fenced by a channel rebind is never rewritten, since it would refuse to run; the upgrade reports the abandoned link instead. No tracked operation rewrites a fenced configuration yet.
- The broker's ledger is copied into the refresh backup folder before newer broker code first runs.

### Maintenance

- The companion refresh suite and the Python refresher suite now run in the installer CI job on macOS, and changes to the refresher route to that job.

## Maintenance review

Scope covers `scripts/lib/refresh-installed-companions.mjs`, `docker/tailscale/refresh_broker_consumers.py`, the installer upgrade's Host, coordinator and finish steps, the Lab update's attention check, and the installer CI job and its path routing. Coordinator pins (`previewBrokerDeployment`, `previewBroker`) are never edited or removed. `previewBroker` always holds; `previewBrokerDeployment` holds while its worker is inside the installed Host release or the running coordinator release, and an unresolvable release link keeps every pin. The refresher changes `host-config.json` only to repoint an abandoned in-installation CLI link on a broker without a migration fence, after and before the broker's own fence and channel checks. A Host source update reports through the coordinator, which already reads the publisher's companions line; an interface-only publication from another folder refreshes nothing. No wire schema changed. `docs/preview-broker-maintenance.md` and `docs/execution-installation.md` describe the rule. README overview and onboarding are unchanged.
