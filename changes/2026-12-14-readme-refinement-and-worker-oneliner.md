### Improvements

- Refine the root `README.md` with positive feature framing, value-ranked Power Tools leading with **Factories for Every Project**, simplified symmetrical one-line Install and Install a Worker sections, a refreshed **Your Own Domain, Privately** section with architecture diagram, and a single footer Origin note crediting Paseo.
- Upload `install-worker.sh` alongside `install.sh` on primary GitHub Releases in `scripts/vorteo-release.mjs` so `releases/latest/download/install-worker.sh` serves the Worker one-liner directly.
- Reattach `/dev/tty` in `scripts/vorteo-node/install-worker.sh` when invoked via `curl | bash` on a terminal while keeping non-interactive and agent invocations fail-closed.

## Maintenance review

- Scope covers `README.md`, `scripts/vorteo-release.mjs`, `scripts/vorteo-release.test.mjs`, and `scripts/vorteo-node/install-worker.sh`.
- Verified: `node --test scripts/vorteo-release.test.mjs scripts/vorteo-node/install-node.test.mjs` (22/22 passed), `bash -n scripts/vorteo-node/install-worker.sh`, README audit confirmed all 8 media embeds preserved, all relative links valid, zero em/en dashes or forbidden filler words, and Paseo mentioned once in the footer Origin section.
