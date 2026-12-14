### Improvements

- Simplify the system architecture diagram in `docs/workers.md` to focus strictly on the Workers control plane and symmetric per-Worker daemon anatomy, remove hardware-specific product names (such as Mac Studio), and move legacy Dev container migration documentation out of `docs/workers.md` into `docs/docker.md#migrating-off-legacy-dev-containers`.

## Maintenance review

Documentation-only refinement with no code or runtime behavior changes. Cross-links in `README.md`, `docs/README.md`, `docs/architecture.md`, `docs/docker.md`, `docs/execution-installation.md`, and `docs/host-handoff.md` now point legacy Dev migration to `docs/docker.md` while keeping `docs/workers.md` dedicated to the Workers architecture and Wire v1 API.
