### Features

- Durable sessions can be turned on for an installation the installer made. The coordinator plans and reports the session host job through `deployment.hostReleaseLink` when the Host daemon starts through that link, and `enable-durable-sessions` accepts such an installation. Until now both required Host source updates.

### Fixes

- The installer engine refuses to select a Host release without the session host while the session host job is installed, in its upgrade and in its Host release step, as the coordinator already does for the releases it selects.
- A snapshot restore is refused while the session host job is installed: it would replace the Host home under running hosted sessions.

## Maintenance review

Durable provider sessions entry revised. `sessionHostReleaseLink` in `session-host-job.ts` returns `sourceUpdates.currentReleaseLink`, else `deployment.hostReleaseLink` when `host.startupValidation.entrypoint` runs through it; the job plan, the status, the executor wiring in `main.ts` and `ensureSessionHostReleaseGuard` use it, so installations with Host source updates behave as before. `scripts/installer/session-host-release.mjs` holds the engine's check, called from `hostStep` in `upgrade.mjs` and `hostRelease` in `apply.mjs` before the link moves; `uninstall` shares its job name. `scripts/lib/durable-sessions-setup.mjs` accepts the same two layouts. The link counts only when the Host entrypoint equals the supervisor entrypoint under it, as `config.ts` requires for source updates. The installer check counts the job as installed when its file exists or launchd has it loaded. `createReleaseUpgradeRuntime` takes `sessionHostInstalled` and its `restore` refuses while it holds. No wire, stored-data or interface code change; what an owner sees does change, because the Session host card's Install becomes available on every installation the installer made. Lab self-updates still repoint the Host link without the check and delete old releases without asking the session host. Tests extend the existing session host job, release guard, installer upgrade and Host setup suites; each new case failed on the unchanged code. The coordinator's job install on an installer-made installation is covered with the suite's fake launchd, not a live one. README overview and onboarding are unchanged.
