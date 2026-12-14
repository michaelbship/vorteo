#!/usr/bin/env bash
# One-line bootstrap installer for vorteo-worker / vorteo-node (macOS + Linux).
# Supports explicit CLI flags (--profile, --roots, --listen, --state, --channel, --tag,
# --binary, --bin, --no-service) as well as VORTEO_NODE_* environment variables.
# Fails closed on unknown flags, invalid profiles, or scoped-user without --roots.
set -euo pipefail

REPO="${VORTEO_NODE_REPO:-terran-labs/vorteo}"
CHANNEL="${VORTEO_NODE_CHANNEL:-beta}"
STATE_DIR="${VORTEO_NODE_STATE:-$HOME/.vorteo-node}"
PROFILE="${VORTEO_NODE_PROFILE:-full-user}"
ROOTS="${VORTEO_NODE_ROOTS:-}"
LISTEN="${VORTEO_NODE_LISTEN:-}"
BIN_LINK="${VORTEO_NODE_BIN:-$HOME/.local/bin/vorteo-node}"
TAG="${VORTEO_NODE_TAG:-}"
LOCAL_BINARY="${VORTEO_NODE_BINARY:-}"
REGISTER_SERVICE="${VORTEO_NODE_REGISTER_SERVICE:-1}"

usage() {
  cat <<'EOF'
Usage: install-node.sh [options]
  --profile <full-user|scoped-user|multi-tenant-system>
  --roots <comma-separated-dirs>   Required when --profile scoped-user
  --listen <host:port|none>        Inbound mTLS listen address
  --state <dir>                    Private state directory (default: ~/.vorteo-node)
  --bin <path>                     Destination binary symlink (default: ~/.local/bin/vorteo-node)
  --channel <beta|stable>          Release channel (default: beta)
  --tag <node-vX.Y.Z>              Explicit node-* release tag
  --binary <local-path>            Install from an already-verified local binary file
  --no-service                     Skip launchd / systemd service registration
  -h, --help                       Show this help
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --profile)
      [ "$#" -ge 2 ] || { echo "Missing value for --profile" >&2; exit 2; }
      PROFILE="$2"; shift 2 ;;
    --profile=*)
      PROFILE="${1#*=}"; shift ;;
    --roots)
      [ "$#" -ge 2 ] || { echo "Missing value for --roots" >&2; exit 2; }
      ROOTS="$2"; shift 2 ;;
    --roots=*)
      ROOTS="${1#*=}"; shift ;;
    --listen)
      [ "$#" -ge 2 ] || { echo "Missing value for --listen" >&2; exit 2; }
      LISTEN="$2"; shift 2 ;;
    --listen=*)
      LISTEN="${1#*=}"; shift ;;
    --state)
      [ "$#" -ge 2 ] || { echo "Missing value for --state" >&2; exit 2; }
      STATE_DIR="$2"; shift 2 ;;
    --state=*)
      STATE_DIR="${1#*=}"; shift ;;
    --bin)
      [ "$#" -ge 2 ] || { echo "Missing value for --bin" >&2; exit 2; }
      BIN_LINK="$2"; shift 2 ;;
    --bin=*)
      BIN_LINK="${1#*=}"; shift ;;
    --channel)
      [ "$#" -ge 2 ] || { echo "Missing value for --channel" >&2; exit 2; }
      CHANNEL="$2"; shift 2 ;;
    --channel=*)
      CHANNEL="${1#*=}"; shift ;;
    --tag)
      [ "$#" -ge 2 ] || { echo "Missing value for --tag" >&2; exit 2; }
      TAG="$2"; shift 2 ;;
    --tag=*)
      TAG="${1#*=}"; shift ;;
    --binary)
      [ "$#" -ge 2 ] || { echo "Missing value for --binary" >&2; exit 2; }
      LOCAL_BINARY="$2"; shift 2 ;;
    --binary=*)
      LOCAL_BINARY="${1#*=}"; shift ;;
    --no-service)
      REGISTER_SERVICE="0"; shift ;;
    -h|--help)
      usage; exit 0 ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2 ;;
  esac
done

case "$PROFILE" in
  full-user|scoped-user|multi-tenant-system) ;;
  *)
    echo "Invalid --profile '${PROFILE}': must be full-user, scoped-user, or multi-tenant-system." >&2
    exit 2 ;;
esac

if [ "$PROFILE" = "scoped-user" ] && [ -z "$ROOTS" ]; then
  echo "Refusing --profile scoped-user without explicit --roots <comma-separated-dirs>." >&2
  exit 2
fi

case "$CHANNEL" in
  beta|stable) ;;
  *)
    echo "Invalid --channel '${CHANNEL}': must be beta or stable." >&2
    exit 2 ;;
esac

os_name() {
  case "$(uname -s)" in
    Darwin) echo "darwin" ;;
    Linux)  echo "linux" ;;
    *) echo "Unsupported OS: $(uname -s)" >&2; exit 1 ;;
  esac
}

arch_name() {
  case "$(uname -m)" in
    arm64|aarch64) echo "arm64" ;;
    x86_64|amd64)  echo "amd64" ;;
    *) echo "Unsupported arch: $(uname -m)" >&2; exit 1 ;;
  esac
}

sha256_file() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    sha256sum "$1" | awk '{print $1}'
  fi
}

atomic_symlink() {
  local target="$1"
  local link_path="$2"
  local tmp_link="${link_path}.tmp.$$"
  rm -f "$tmp_link"
  ln -s "$target" "$tmp_link"
  mv -f "$tmp_link" "$link_path"
}

OS="$(os_name)"
ARCH="$(arch_name)"
ASSET="vorteo-node-${OS}-${ARCH}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

if [ -n "$LOCAL_BINARY" ]; then
  if [ ! -f "$LOCAL_BINARY" ]; then
    echo "Local binary not found: ${LOCAL_BINARY}" >&2
    exit 1
  fi
  VERSION="${TAG#node-}"
  if [ -z "$VERSION" ]; then
    VERSION="local"
  fi
  SOURCE_BIN="$LOCAL_BINARY"
else
  if [ -z "$TAG" ]; then
    # Resolve newest node-* release matching channel across paginated GitHub Releases (100/page).
    for PAGE in 1 2 3 4 5; do
      API_URL="https://api.github.com/repos/${REPO}/releases?per_page=100&page=${PAGE}"
      BODY="$(curl -fsSL "$API_URL")"
      TAG="$(printf '%s\n' "$BODY" | awk -v ch="$CHANNEL" '
        /"tag_name":/ {
          gsub(/[",]/, "", $2);
          if ($2 ~ /^node-/) {
            if (ch == "beta" && $2 ~ /-beta\./) { print $2; exit }
            if (ch == "stable" && $2 !~ /-beta\./) { print $2; exit }
          }
        }')"
      if [ -n "$TAG" ]; then
        break
      fi
      if ! printf '%s\n' "$BODY" | grep -q '"tag_name"'; then
        break
      fi
    done
    if [ -z "$TAG" ]; then
      echo "No vorteo-worker release found for channel '${CHANNEL}' in ${REPO}." >&2
      exit 1
    fi
  fi

  VERSION="${TAG#node-}"
  BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"
  echo "Installing vorteo-worker ${VERSION} (${OS}/${ARCH}, channel=${CHANNEL})..."
  curl -fsSL "${BASE_URL}/${ASSET}" -o "${TMP_DIR}/${ASSET}"
  curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt"

  EXPECTED="$(awk -v f="$ASSET" '$2 == f {print $1}' "${TMP_DIR}/SHA256SUMS.txt")"
  ACTUAL="$(sha256_file "${TMP_DIR}/${ASSET}")"
  if [ -z "$EXPECTED" ] || [ "$EXPECTED" != "$ACTUAL" ]; then
    echo "SHA-256 verification failed for ${ASSET} (expected ${EXPECTED:-missing}, got ${ACTUAL})." >&2
    exit 1
  fi
  SOURCE_BIN="${TMP_DIR}/${ASSET}"
fi

RELEASE_DIR="${STATE_DIR}/releases/${VERSION}"
mkdir -p "$STATE_DIR" "$RELEASE_DIR" "$(dirname "$BIN_LINK")"
chmod 700 "$STATE_DIR"
install -m 755 "$SOURCE_BIN" "${RELEASE_DIR}/vorteo-worker"
atomic_symlink "${RELEASE_DIR}/vorteo-worker" "${STATE_DIR}/current"
atomic_symlink "${STATE_DIR}/current" "$BIN_LINK"
WORKER_LINK="$(dirname "$BIN_LINK")/vorteo-worker"
if [ "$WORKER_LINK" != "$BIN_LINK" ]; then
  atomic_symlink "${STATE_DIR}/current" "$WORKER_LINK"
fi

if [ ! -f "${STATE_DIR}/config.json" ]; then
  INIT_ARGS=(init --state "$STATE_DIR" --profile "$PROFILE" --channel "$CHANNEL")
  if [ -n "$ROOTS" ]; then
    INIT_ARGS+=(--roots "$ROOTS")
  fi
  if [ -n "$LISTEN" ]; then
    INIT_ARGS+=(--listen "$LISTEN")
  fi
  "${STATE_DIR}/current" "${INIT_ARGS[@]}" >/dev/null
fi

if [ "$REGISTER_SERVICE" = "1" ]; then
  if [ "$OS" = "darwin" ]; then
    PLIST="$HOME/Library/LaunchAgents/com.terranlabs.vorteo.node.plist"
    mkdir -p "$(dirname "$PLIST")"
    "${STATE_DIR}/current" service --state "$STATE_DIR" --binary "${STATE_DIR}/current" > "$PLIST"
    launchctl bootout "gui/$(id -u)/com.terranlabs.vorteo.node" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
    echo "Registered LaunchAgent: ${PLIST}"
  elif [ "$OS" = "linux" ] && command -v systemctl >/dev/null 2>&1; then
    UNIT="$HOME/.config/systemd/user/vorteo-node.service"
    mkdir -p "$(dirname "$UNIT")"
    "${STATE_DIR}/current" service --state "$STATE_DIR" --binary "${STATE_DIR}/current" > "$UNIT"
    systemctl --user daemon-reload
    systemctl --user enable --now vorteo-node.service
    echo "Registered systemd user service: ${UNIT}"
  fi
fi

echo ""
echo "vorteo-worker ${VERSION} installed at ${WORKER_LINK} (compat alias: ${BIN_LINK})"
echo "Next step: link this machine to your Vorteo Host from Settings -> System -> Workers:"
echo "  ${WORKER_LINK} link <pairing-token>"
