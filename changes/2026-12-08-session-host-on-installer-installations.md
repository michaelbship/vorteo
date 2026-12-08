### Features

- Durable sessions can be turned on for an installation the installer made. The coordinator plans and reports the session host job through `deployment.hostReleaseLink` when the Host daemon starts through that link, and `enable-durable-sessions` accepts such an installation. Until now both required Host source updates.

### Fixes

- The installer engine refuses to select a Host release without the session host while the session host job is installed, in its upgrade and in its Host release step, as the coordinator already does for the releases it selects.

## Maintenance review

Durable provider sessions entry revised. `sessionHostReleaseLink` in `session-host-job.ts` returns `sourceUpdates.currentReleaseLink`, else `deployment.hostReleaseLink` when `host.startupValidation.entrypoint` runs through it; the job plan, the status, the executor wiring in `main.ts` and `ensureSessionHostReleaseGuard` use it, so installations with Host source updates behave as before. `scripts/installer/session-host-release.mjs` holds the engine's check, called from `hostStep` in `upgrade.mjs` and `hostRelease` in `apply.mjs` before the link moves; `uninstall` shares its job name. `scripts/lib/durable-sessions-setup.mjs` accepts the same two layouts. No wire, stored-data or interface change. Lab self-updates still repoint the Host link without the check. Tests extend the existing session host job, release guard, installer upgrade and Host setup suites; each new case failed on the unchanged code. The coordinator's job install on an installer-made installation is covered with the suite's fake launchd, not a live one. README overview and onboarding are unchanged.
