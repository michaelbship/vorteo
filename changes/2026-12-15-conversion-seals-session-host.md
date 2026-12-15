### Fixes

- The installer's conversion from Host source updates now handles an installation with release seals on and a session host job installed, instead of refusing it with a fix the owner could not carry out. It turns release seals off in both service files and the configuration, and removes the session host job and the durable sessions setting once the Host has stopped, which is where running agent sessions end. Each is journaled, kept in the attempt's backups and put back exactly if the Host or the coordinator does not become ready.
- The plan lists these as steps: move the Host to the standard link, remove the managed launcher settings, turn release seals off, remove the session host job. It also says that durable sessions end.
- `install.sh --plan-only` now prints every refusal that applies, not only the first.
- Refusals no longer point at Installation controls for something that cannot be done there.

## Maintenance review

Extends `scripts/installer/source-update-conversion.mjs` and the `upgrade-convert` step of `scripts/installer/upgrade.mjs`; installer-made installations are unchanged. `docs/execution-installation.md` describes the added changes under Upgrades with the installer. The README is unchanged. `scripts/installer/upgrade.test.mjs` gains a fixture with the layout the plan-only run reported on a production installation, covering the conversion, a failed Host, a failed coordinator and a kill at each new mutation on the launchd fake. No real launchd service, coordinator or installation has run this.
