### Features

- A linked Mac Node can follow the signed Node release selected by its Host when idle. Turn off **Follow Host release** in Preferences to keep updates manual. The Linux tray can check the same pin and shows when a local installation is needed.

## Maintenance review

- Host heartbeats use the optional Node preference, exact release pin and matching channel. Older Nodes and Hosts without a pin do nothing. The Node rechecks local policy, the signed version and idle state before an automatic update, retaining rollback and downgrade safeguards.
- Local preferences use the existing socket. Custom manifest sources stay independent. Linux checks the signed release without remote installation because its service lacks a verified detached rollback helper.
- Extended the unloaded profile switch regression case to check the live and persisted Node selection, certificate pin, primary Node and Host exclusion.
