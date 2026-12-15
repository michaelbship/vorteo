### Fixes

- Prefer Tailscale MagicDNS hostname (falling back to Tailscale IPv4) across `vorteo-worker link` JSON (`endpoint`), `vorteo-worker install`, `/local/status`, and the macOS menu bar companion's **Copy Endpoint** action, including standard macOS Tailscale binary paths when running under `launchd`'s minimal `PATH`.

## Maintenance review

- Scope covers `tools/vorteo-node/internal/{sys,cli,daemon}` and `tools/vorteo-node/macos/VorteoWorkerMenuBar`.
- Verified: `go vet ./...` (darwin and linux), `go test -count=1 -race ./internal/sys/... ./internal/cli/... ./internal/daemon/...`, and live `control.sock` + `Vorteo Worker.app` verification on macOS returning the machine's `.ts.net:9443` MagicDNS endpoint.
