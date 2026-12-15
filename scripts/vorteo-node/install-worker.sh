#!/usr/bin/env bash
# Compatibility wrapper for scripts/vorteo-node/install-node.sh.
# Published GitHub Releases upload install-node.sh directly under both names so
# `curl ... | bash` works from either URL.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "${SCRIPT_DIR}/install-node.sh" "$@"
