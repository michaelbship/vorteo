#!/usr/bin/env bash
# One-line bootstrap installer for vorteo-node (macOS + Linux).
# Downloads the matching binary, verifies SHA-256, installs atomic current symlink,
# initializes private state, and prints or registers launchd / systemd service.
set -euo pipefail

REPO="${VORTEO_NODE_REPO:-terran-labs/vorteo}"
CHANNEL="${VORTEO_NODE_CHANNEL:-beta}"
STATE_DIR="${VORTEO_NODE_STATE:-$HOME/.vorteo-node}"
PROFILE="${VORTEO_NODE_PROFILE:-full-user}"
BIN_LINK="${VORTEO_NODE_BIN:-$HOME/.local/bin/vorteo-node}"
TAG="${VORTEO_NODE_TAG:-}"
REGISTER_SERVICE="${VORTEO_NODE_REGISTER_SERVICE:-1}"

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
    # Stop paginating once an empty page is returned.
    if ! printf '%s\n' "$BODY" | grep -q '"tag_name"'; then
      break
    fi
  done
  if [ -z "$TAG" ]; then
    echo "No vorteo-node release found for channel '${CHANNEL}' in ${REPO}." >&2
    exit 1
  fi
fi

VERSION="${TAG#node-}"
BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"
RELEASE_DIR="${STATE_DIR}/releases/${VERSION}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "Installing vorteo-node ${VERSION} (${OS}/${ARCH}, channel=${CHANNEL})..."
curl -fsSL "${BASE_URL}/${ASSET}" -o "${TMP_DIR}/${ASSET}"
curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt"

EXPECTED="$(awk -v f="$ASSET" '$2 == f {print $1}' "${TMP_DIR}/SHA256SUMS.txt")"
ACTUAL="$(sha256_file "${TMP_DIR}/${ASSET}")"
if [ -z "$EXPECTED" ] || [ "$EXPECTED" != "$ACTUAL" ]; then
  echo "SHA-256 verification failed for ${ASSET} (expected ${EXPECTED:-missing}, got ${ACTUAL})." >&2
  exit 1
fi

mkdir -p "$STATE_DIR" "$RELEASE_DIR" "$(dirname "$BIN_LINK")"
chmod 700 "$STATE_DIR"
install -m 755 "${TMP_DIR}/${ASSET}" "${RELEASE_DIR}/vorteo-worker"
atomic_symlink "${RELEASE_DIR}/vorteo-worker" "${STATE_DIR}/current"
atomic_symlink "${STATE_DIR}/current" "$BIN_LINK"
WORKER_LINK="$(dirname "$BIN_LINK")/vorteo-worker"
if [ "$WORKER_LINK" != "$BIN_LINK" ]; then
  atomic_symlink "${STATE_DIR}/current" "$WORKER_LINK"
fi

if [ ! -f "${STATE_DIR}/config.json" ]; then
  "${STATE_DIR}/current" init --state "$STATE_DIR" --profile "$PROFILE" --channel "$CHANNEL" >/dev/null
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
echo "vorteo-node ${VERSION} installed at ${BIN_LINK}"
echo "Next step: link this machine to your Vorteo Host from Settings -> Nodes:"
echo "  ${BIN_LINK} link <pairing-token>"
