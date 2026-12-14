### Improvements

- Add comprehensive Workers technical documentation (`docs/workers.md` and `tools/vorteo-node/README.md`) covering system topology, a side-by-side breakdown of industry-standard primitives vs. Vorteo's custom Worker layer, Wire v1 pinned TLS 1.3 mTLS transport and `vnode1.` pairing, the full 14-route HTTP/JSON daemon API specification, the `pressure.sock` local inference hook, DRF fair-share QoS scheduling with the 24-hour half-life WAL ledger and 4-rung pressure ladder, execution profiles (`full-user`, `scoped-user`, `multi-tenant-system`) and Host `dir_fd` confinement, ECDSA hash-chained audit custody, Host WebSocket RPCs, agent tools, CLI commands, guided legacy Dev container migration, and independent self-updater operations.
- Overhaul `README.md` and reorganize `docs/README.md` into categorized tables indexing every top-level document in `docs/`.
- Refresh `docs/architecture.md`, `docs/product.md`, `docs/execution-installation.md`, `docs/docker.md`, `docs/host-handoff.md`, `docs/permissions.md`, `docs/rpc-namespacing.md`, `docs/glossary.md`, and `docs/vorteo-customizations.md` to reflect the Docker-free Host-only default, linked Workers, `nodes.*` RPC namespaces/permissions, and guided legacy Dev migration, and fix broken local documentation links in `docs/plugins.md` and `docs/vorteo-customizations.md`.

## Maintenance review

Documentation-only overhaul with no code or runtime behavior changes. `README.md` preserves all author-created media assets, `docs/README.md` now indexes 100% of top-level `docs/*.md` files with zero broken local links across `docs/`, and `docs/vorteo-customizations.md` removes one duplicated stale bullet pair while cross-linking to `docs/workers.md`.
