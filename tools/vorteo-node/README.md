# `vorteo-worker` (`vorteo-node`)

Zero-dependency Go 1.24 remote execution daemon for Vorteo Workers.

For the complete architecture, Wire v1 HTTP/JSON API specification, DRF fair-share QoS scheduler, 4-rung pressure ladder, `pressure.sock` contract, OS isolation profiles, cryptographic audit chain, and operator guides, see [docs/workers.md](../../docs/workers.md).

## Build and Test

```sh
# Run the full Go test suite with race detector
go test -v -race ./...

# Build for the current host
go build -trimpath -o dist/vorteo-worker ./cmd/vorteo-node

# Cross-compile static Linux binary pinned to a release version
GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -trimpath \
  -ldflags "-s -w -X github.com/terran-labs/vorteo/tools/vorteo-node/internal/daemon.BuildVersion=26.12.1302" \
  -o dist/vorteo-node-linux-arm64 ./cmd/vorteo-node
```

## Quick Commands

```sh
# Initialize state directory and ECDSA P-256 identity
vorteo-worker init --profile full-user --listen "<tailscale-ip>:9443"

# Pair with a Vorteo Home Host using a vnode1. token from Settings -> System -> Workers
vorteo-worker link "vnode1.<token>"

# Run local + live TLS serving diagnostics
vorteo-worker doctor --live --expect-profile full-user

# Generate launchd plist (macOS) or systemd unit (Linux)
vorteo-worker service --binary /usr/local/bin/vorteo-worker

# Verify an exported audit chain offline
vorteo-worker audit verify --cert ~/.vorteo-node/node.crt --log ~/.vorteo-node/audit/events.jsonl
```
