### Features

- Add `vorteo-node-tray`, an optional Linux desktop tray for the local Vorteo Node (StatusNotifierItem over D-Bus, pure Go, no CGO). It shows Host contact, running and queued jobs, load, memory, disk and power, and can pause the queue, toggle pause on battery, manage login start, copy the hostname, and restart or stop the Node service.
- `install-node.sh` accepts `--tray` and `--no-tray`. It installs the checksum-verified tray from the release after asking on an interactive Linux desktop install, and skips it on headless or non-interactive installs unless `--tray` is passed.
- The Node release workflow builds `vorteo-node-tray-linux-{amd64,arm64}.tar.gz` in a best-effort job that cannot block a daemon release.

## Maintenance review

- Scope covers `tools/vorteo-node/linux/vorteo-node-tray`, `scripts/vorteo-node/install-node.sh`, `.github/workflows/vorteo-node-release.yml` and `docs/nodes.md`. No daemon, wire protocol, Host or app code changed.
- The tray uses only existing local control socket routes (`GET /local/status`, `POST /local/pause`, `POST /local/preferences` with `pauseOnBattery`). It offers no keep-awake control because that preference only acts on macOS, and it tolerates daemons that omit the Host connection fields.
- The release workflow now makes compatibility copies for the four daemon binaries by name instead of by glob, so companion archives get no `vorteo-worker-*` copy.
- Verified locally: `go vet ./...` and `go test -count=1 -race ./...` in the tray module, and `bash -n` on the installer. Not verified: the tray has not run in a real Linux desktop session, and the installer's tray path has no automated test.
