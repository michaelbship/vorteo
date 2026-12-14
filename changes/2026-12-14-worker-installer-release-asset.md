### Improvements

- Upload `scripts/vorteo-node/install-worker.sh` alongside `install.sh` on primary GitHub Releases in `scripts/vorteo-release.mjs` so future releases serve `releases/latest/download/install-worker.sh`.
- Reattach `/dev/tty` in `scripts/vorteo-node/install-worker.sh` when invoked via `curl | bash` on an interactive terminal while keeping non-interactive and agent runs fail-closed.

## Maintenance review

- Scope is limited to `scripts/vorteo-release.mjs`, `scripts/vorteo-release.test.mjs`, and `scripts/vorteo-node/install-worker.sh`.
- Verified: `npm run lint` (0 warnings, 0 errors), `bash -n scripts/vorteo-node/install-worker.sh`, and `node --test scripts/vorteo-release.test.mjs scripts/vorteo-node/install-node.test.mjs` (22/22 passed).
