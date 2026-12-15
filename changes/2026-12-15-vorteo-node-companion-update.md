### Features

- Node releases can carry a prebuilt macOS menu bar app, and the installer uses it without needing Xcode tools, falling back to a source build and saying which happened.
- A Node update also updates the menu bar app or Linux tray that a release installed, after the Node update itself is confirmed.

## Maintenance review

- Scope covers `tools/vorteo-node/internal/updater` (new `companion.go`, one best-effort call in `StageFromManifest`, one call after the health check in `ApplyFromManifest`, an optional `companionArtifacts` map in the signed payload), `tools/vorteo-node/internal/daemon` (new `companion_sync.go`; `Serve` and `ServeListener` call it after boot reconciliation returns; two optional fields on `GET /local/status`), `tools/vorteo-node/internal/cli` (`manifest sign --companions`, a stderr line from `update apply`), `scripts/vorteo-node/install-node.sh`, the Node release workflow, the menu bar `build.sh` (`--target`) and `docs/nodes.md`.
- Nothing in the reviewed confirm, rollback, watchdog or lock code changed. The post-reconcile step acts only on `last-update.json` naming the running version as applied with no pending marker, reads that file under the decision lock, and does the swap outside it.
- The app is replaced only after the Node update is confirmed, so a rollback has nothing to restore. A companion failure is recorded in `last-companion-sync.json` and never fails, delays beyond 20 seconds, or undoes a Node update.
- An update never installs an app where there is none, and never replaces an app that did not come from a release: the installer records the installed app's executable hash and only a matching app is replaced.
- The macOS release job and the tray job are optional: `publish` runs whenever the daemon builds succeeded, and the manifest lists only archives that exist.
- The installer downloads nothing for the menu bar app when `--sha256` is given or the source is not https, matching the tray rule. This also stops a pinned install from failing on the menu bar source archive's checksum.
- Verified locally: `go vet` for darwin and linux, `go test -race` on `internal/updater`, `internal/daemon` and `internal/cli`, the installer tests (the Linux tray case in a Linux container), `bash -n`. Not verified: the release workflow jobs have not run on GitHub, no published release carries the archives, the menu bar prebuilt install path has no automated test, and no real update has swapped an app.
