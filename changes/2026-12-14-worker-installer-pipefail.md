### Fixes

- Avoid `SIGPIPE` (`Broken pipe`) under `set -euo pipefail` on macOS bash 3.2 in `scripts/vorteo-node/install-worker.sh` and `scripts/vorteo-node/install-node.sh` by reading GitHub Releases API JSON from a temporary file instead of piping into `awk`/`grep`, and extracting `profile` with `sed` without piping to `head`.

## Maintenance review

- Scope is limited to `scripts/vorteo-node/install-worker.sh`, `scripts/vorteo-node/install-node.sh`, and `scripts/vorteo-node/install-node.test.mjs`.
- Verified: `npm run lint` (0 warnings, 0 errors), `bash -n`, `node --test scripts/vorteo-node/install-node.test.mjs` (4/4 including a new >250 KiB GitHub Releases JSON regression test), and live zero-tag `install-worker.sh --demo` against GitHub Releases.
