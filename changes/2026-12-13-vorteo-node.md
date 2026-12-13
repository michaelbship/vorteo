### Features

- Add the unified, zero-dependency Go Execution Node daemon (`tools/vorteo-node`) for macOS and Linux (`arm64`/`amd64`) with pinned TLS 1.3 mTLS (inbound and outbound reverse-dial), three local execution profiles (`full-user`, `scoped-user`, `multi-tenant-system`), DRF fair-share scheduling with a 24-hour half-life usage ledger, a 4-rung latency/pressure ladder with a decoupled local `oMLX` pressure and reservation hook, monotonic ECDSA-signed hash-chain audit logging with live Host witnessing, scoped filesystem operations, resumable 4 MiB SHA-256 transfers, and an Ed25519-verified self-updater with 60-second automatic rollback.
- Add independent beta/stable GitHub Actions release automation (`.github/workflows/vorteo-node-release.yml`) and one-line POSIX bootstrap installer (`scripts/vorteo-node/install-node.sh`) under non-`v*` `node-*` tags.
- Wire Execution Nodes into `@getpaseo/protocol` (`nodes.*` RPCs, `features.executionNodes`, optional `attachedNodeIds` and `primaryNodeId`), `@getpaseo/server` (`ExecutionNodeRegistry`, `NodeAuditWitness`, native/MCP tools `node_status`, `node_exec`, `node_fs`, `node_transfer`), `@getpaseo/client`, `@getpaseo/cli` (`vorteo node`), and `@getpaseo/app` (Settings → Execution Nodes management/pairing/audit UI and Stage 1 multi-select Node picker).
- Simplify fresh Host installation (`install.sh` and `scripts/installer/demo.mjs`) to default to Host-only (`devContainer: false`) with zero default Docker dependency while preserving optional `--dev-container=yes` and legacy Dev container adoption.

## Maintenance review

Added the Execution Nodes feature entry and its current MVP boundaries (macOS/Linux POSIX targets, daemon-level audit with post-MVP OS-kernel sensors, and deferred Windows support) to `docs/vorteo-customizations.md`.
