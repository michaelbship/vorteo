#!/usr/bin/env bash
# One-line bootstrap installer for vorteo-worker / vorteo-node (macOS + Linux).
# Supports explicit CLI flags (--profile, --roots, --listen, --state, --channel, --tag,
# --payload-dir, --payload-url, --version, --sha256, --binary, --bin, --no-service)
# as well as VORTEO_NODE_* environment variables.
# Fails closed on unknown flags, invalid profiles, scoped-user without --roots,
# missing checksums, version mismatches, or SHA-256 verification failures.
set -euo pipefail

REPO="${VORTEO_NODE_REPO:-terran-labs/vorteo}"
CHANNEL="${VORTEO_NODE_CHANNEL:-beta}"
STATE_DIR="${VORTEO_NODE_STATE:-$HOME/.vorteo-node}"
PROFILE="${VORTEO_NODE_PROFILE:-full-user}"
ROOTS="${VORTEO_NODE_ROOTS:-}"
LISTEN="${VORTEO_NODE_LISTEN:-}"
BIN_LINK="${VORTEO_NODE_BIN:-$HOME/.local/bin/vorteo-node}"
TAG="${VORTEO_NODE_TAG:-}"
PAYLOAD_DIR="${VORTEO_NODE_PAYLOAD_DIR:-}"
PAYLOAD_URL="${VORTEO_NODE_PAYLOAD_URL:-}"
PINNED_VERSION="${VORTEO_NODE_VERSION:-}"
PINNED_SHA256="${VORTEO_NODE_SHA256:-}"
LOCAL_BINARY="${VORTEO_NODE_BINARY:-}"
GOVERNOR="${VORTEO_WORKER_GOVERNOR:-auto}"
MIN_FREE_DISK="${VORTEO_WORKER_MIN_FREE_DISK:-}"
REGISTER_SERVICE="${VORTEO_NODE_REGISTER_SERVICE:-1}"

usage() {
  cat <<'EOF'
Usage: install-node.sh [options] (compat alias for install-worker.sh)
  --profile <full-user|scoped-user>
  --roots <comma-separated-dirs>   Required when --profile scoped-user
  --listen <host:port|none>        Inbound mTLS listen address
  --governor <auto|steward|none>   Optional host resource governor (default: auto)
  --min-free-disk <size>           OS free-disk safety floor (e.g. 20G, 60GiB)
  --state <dir>                    Private state directory (default: ~/.vorteo-node)
  --bin <path>                     Destination binary symlink (default: ~/.local/bin/vorteo-node)
  --channel <beta|stable>          Release channel (default: beta)
  --tag <release-tag>              Explicit GitHub release tag (e.g. node-vX.Y.Z or release-X.Y.Z)
  --payload-dir <dir>              Install from a staged payload dir with SHA256SUMS.txt + VERSION
  --payload-url <base-url>         Install from a pinned base URL serving binary + SHA256SUMS.txt
  --version <ver>                  Pinned worker version (required with --payload-url)
  --sha256 <64-hex>                Expected SHA-256 digest pin for the target binary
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
    --governor)
      [ "$#" -ge 2 ] || { echo "Missing value for --governor" >&2; exit 2; }
      GOVERNOR="$2"; shift 2 ;;
    --governor=*)
      GOVERNOR="${1#*=}"; shift ;;
    --min-free-disk)
      [ "$#" -ge 2 ] || { echo "Missing value for --min-free-disk" >&2; exit 2; }
      MIN_FREE_DISK="$2"; shift 2 ;;
    --min-free-disk=*)
      MIN_FREE_DISK="${1#*=}"; shift ;;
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
    --payload-dir)
      [ "$#" -ge 2 ] || { echo "Missing value for --payload-dir" >&2; exit 2; }
      PAYLOAD_DIR="$2"; shift 2 ;;
    --payload-dir=*)
      PAYLOAD_DIR="${1#*=}"; shift ;;
    --payload-url)
      [ "$#" -ge 2 ] || { echo "Missing value for --payload-url" >&2; exit 2; }
      PAYLOAD_URL="$2"; shift 2 ;;
    --payload-url=*)
      PAYLOAD_URL="${1#*=}"; shift ;;
    --version)
      [ "$#" -ge 2 ] || { echo "Missing value for --version" >&2; exit 2; }
      PINNED_VERSION="$2"; shift 2 ;;
    --version=*)
      PINNED_VERSION="${1#*=}"; shift ;;
    --sha256)
      [ "$#" -ge 2 ] || { echo "Missing value for --sha256" >&2; exit 2; }
      PINNED_SHA256="$2"; shift 2 ;;
    --sha256=*)
      PINNED_SHA256="${1#*=}"; shift ;;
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
  full-user|scoped-user) ;;
  *)
    echo "Invalid --profile '${PROFILE}': must be full-user or scoped-user." >&2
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

if [ -n "$PINNED_SHA256" ]; then
  PINNED_SHA256="$(printf '%s' "$PINNED_SHA256" | tr 'A-F' 'a-f')"
  case "$PINNED_SHA256" in
    *[!0-9a-f]*)
      echo "Invalid --sha256 digest: must be 64 lowercase hex characters." >&2
      exit 2 ;;
  esac
  if [ "${#PINNED_SHA256}" -ne 64 ]; then
    echo "Invalid --sha256 digest length: expected 64 hex characters." >&2
    exit 2
  fi
fi

SOURCE_MODES=0
[ -n "$PAYLOAD_DIR" ] && SOURCE_MODES=$((SOURCE_MODES + 1))
[ -n "$PAYLOAD_URL" ] && SOURCE_MODES=$((SOURCE_MODES + 1))
[ -n "$LOCAL_BINARY" ] && SOURCE_MODES=$((SOURCE_MODES + 1))
if [ "$SOURCE_MODES" -gt 1 ]; then
  echo "Specify at most one of --payload-dir, --payload-url, or --binary." >&2
  exit 2
fi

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
    shasum -a 256 "$1" | awk '{print tolower($1)}'
  else
    sha256sum "$1" | awk '{print tolower($1)}'
  fi
}

verify_checksums_file() {
  local sums_file="$1"
  local target_file="$2"
  local asset_name="$3"
  if [ ! -f "$sums_file" ]; then
    echo "Missing checksum manifest: ${sums_file}" >&2
    exit 1
  fi
  local expected
  expected="$(awk -v f="$asset_name" '$2 == f || $2 == ("*" f) {print tolower($1); exit}' "$sums_file")"
  local actual
  actual="$(sha256_file "$target_file")"
  if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
    echo "SHA-256 verification failed for ${asset_name} (expected ${expected:-missing}, got ${actual})." >&2
    exit 1
  fi
  if [ -n "$PINNED_SHA256" ] && [ "$PINNED_SHA256" != "$actual" ]; then
    echo "SHA-256 pin mismatch for ${asset_name} (pinned ${PINNED_SHA256}, got ${actual})." >&2
    exit 1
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

if [ -n "$PAYLOAD_DIR" ]; then
  if [ ! -d "$PAYLOAD_DIR" ]; then
    echo "Payload directory not found: ${PAYLOAD_DIR}" >&2
    exit 1
  fi
  FILE_VERSION=""
  if [ -f "${PAYLOAD_DIR}/VERSION" ]; then
    FILE_VERSION="$(tr -d ' \t\r\n' < "${PAYLOAD_DIR}/VERSION")"
  fi
  if [ -n "$PINNED_VERSION" ] && [ -n "$FILE_VERSION" ] && [ "$PINNED_VERSION" != "$FILE_VERSION" ]; then
    echo "Worker payload version mismatch (requested ${PINNED_VERSION}, payload has ${FILE_VERSION})." >&2
    exit 1
  fi
  VERSION="${PINNED_VERSION:-$FILE_VERSION}"
  if [ -z "$VERSION" ]; then
    echo "Pinned version is required for --payload-dir (supply --version or a VERSION file)." >&2
    exit 1
  fi
  CANDIDATE_BIN="${PAYLOAD_DIR}/${ASSET}"
  if [ ! -f "$CANDIDATE_BIN" ]; then
    echo "Worker payload binary missing: ${CANDIDATE_BIN}" >&2
    exit 1
  fi
  verify_checksums_file "${PAYLOAD_DIR}/SHA256SUMS.txt" "$CANDIDATE_BIN" "$ASSET"
  SOURCE_BIN="$CANDIDATE_BIN"
elif [ -n "$PAYLOAD_URL" ]; then
  if [ -z "$PINNED_VERSION" ]; then
    echo "Refusing --payload-url without explicit --version <ver>." >&2
    exit 2
  fi
  case "$PAYLOAD_URL" in
    http://*)
      if [ -z "$PINNED_SHA256" ]; then
        echo "Refusing plain http:// --payload-url without explicit --sha256 <64-hex>." >&2
        exit 2
      fi ;;
    https://*) ;;
    *)
      echo "Invalid --payload-url '${PAYLOAD_URL}': must use https:// (or http:// with --sha256)." >&2
      exit 2 ;;
  esac
  VERSION="$PINNED_VERSION"
  BASE_URL="${PAYLOAD_URL%/}"
  echo "Installing vorteo-worker ${VERSION} (${OS}/${ARCH}) from pinned payload URL..."
  curl -fsSL "${BASE_URL}/${ASSET}" -o "${TMP_DIR}/${ASSET}"
  curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt"
  verify_checksums_file "${TMP_DIR}/SHA256SUMS.txt" "${TMP_DIR}/${ASSET}" "$ASSET"
  SOURCE_BIN="${TMP_DIR}/${ASSET}"
elif [ -n "$LOCAL_BINARY" ]; then
  if [ ! -f "$LOCAL_BINARY" ]; then
    echo "Local binary not found: ${LOCAL_BINARY}" >&2
    exit 1
  fi
  if [ -n "$PINNED_SHA256" ]; then
    ACTUAL="$(sha256_file "$LOCAL_BINARY")"
    if [ "$PINNED_SHA256" != "$ACTUAL" ]; then
      echo "SHA-256 pin mismatch for ${LOCAL_BINARY} (pinned ${PINNED_SHA256}, got ${ACTUAL})." >&2
      exit 1
    fi
  fi
  VERSION="${PINNED_VERSION:-${TAG#node-}}"
  if [ -z "$VERSION" ]; then
    VERSION="local"
  fi
  SOURCE_BIN="$LOCAL_BINARY"
else
  if [ -z "$TAG" ]; then
    # Resolve newest node-* release matching channel across paginated GitHub Releases (100/page).
    RELEASES_JSON="${TMP_DIR}/releases.json"
    for PAGE in 1 2 3 4 5; do
      API_URL="https://api.github.com/repos/${REPO}/releases?per_page=100&page=${PAGE}"
      curl -fsSL "$API_URL" -o "$RELEASES_JSON"
      TAG="$(awk -v ch="$CHANNEL" '
        /"tag_name":/ {
          gsub(/[",]/, "", $2);
          if ($2 ~ /^node-/) {
            if (ch == "beta" && $2 ~ /-beta\./) { print $2; exit }
            if (ch == "stable" && $2 !~ /-beta\./) { print $2; exit }
          }
        }' "$RELEASES_JSON")"
      if [ -n "$TAG" ]; then
        break
      fi
      if ! grep -q '"tag_name"' "$RELEASES_JSON"; then
        break
      fi
    done
    if [ -z "$TAG" ]; then
      echo "No vorteo-worker release found for channel '${CHANNEL}' in ${REPO}." >&2
      exit 1
    fi
  fi

  VERSION="${PINNED_VERSION:-${TAG#node-}}"
  BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"
  echo "Installing vorteo-worker ${VERSION} (${OS}/${ARCH}, channel=${CHANNEL})..."
  curl -fsSL "${BASE_URL}/${ASSET}" -o "${TMP_DIR}/${ASSET}"
  curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt"
  verify_checksums_file "${TMP_DIR}/SHA256SUMS.txt" "${TMP_DIR}/${ASSET}" "$ASSET"
  SOURCE_BIN="${TMP_DIR}/${ASSET}"
fi

# Validate existing Worker config BEFORE swapping `current` so an incompatible
# legacy directory never leaves a running service crash-looping.
if [ -f "${STATE_DIR}/config.json" ]; then
  EXISTING_PROFILE="$(sed -n -e 's/.*"profile"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' -e '/"profile"[[:space:]]*:/q' "${STATE_DIR}/config.json")"
  if [ "$EXISTING_PROFILE" = "multi-tenant-system" ]; then
    echo "Refusing to upgrade legacy 'multi-tenant-system' Worker at ${STATE_DIR}: zero-root vorteo-worker runs one unprivileged full-user Worker per OS user account. Existing state and service were left untouched." >&2
    exit 1
  fi
  if [ -n "$EXISTING_PROFILE" ] && [ "$EXISTING_PROFILE" != "$PROFILE" ]; then
    echo "Existing worker config at ${STATE_DIR}/config.json uses profile '${EXISTING_PROFILE}', not requested '${PROFILE}'." >&2
    exit 1
  fi
fi

RELEASE_DIR="${STATE_DIR}/releases/${VERSION}"
mkdir -p "$STATE_DIR" "$RELEASE_DIR" "$(dirname "$BIN_LINK")"
chmod 700 "$STATE_DIR"
install -m 755 "$SOURCE_BIN" "${RELEASE_DIR}/vorteo-worker"
if [ -L "${STATE_DIR}/current" ]; then
  PREV_TARGET="$(readlink "${STATE_DIR}/current" || true)"
  if [ -n "$PREV_TARGET" ] && [ "$PREV_TARGET" != "${RELEASE_DIR}/vorteo-worker" ]; then
    atomic_symlink "$PREV_TARGET" "${STATE_DIR}/previous"
  fi
fi
atomic_symlink "${RELEASE_DIR}/vorteo-worker" "${STATE_DIR}/current"
atomic_symlink "${STATE_DIR}/current" "$BIN_LINK"
WORKER_LINK="$(dirname "$BIN_LINK")/vorteo-worker"
if [ "$WORKER_LINK" != "$BIN_LINK" ]; then
  atomic_symlink "${STATE_DIR}/current" "$WORKER_LINK"
fi

if [ ! -f "${STATE_DIR}/config.json" ]; then
  INIT_ARGS=(init --state "$STATE_DIR" --profile "$PROFILE" --channel "$CHANNEL" --governor "$GOVERNOR")
  if [ -n "$ROOTS" ]; then
    INIT_ARGS+=(--roots "$ROOTS")
  fi
  if [ -n "$LISTEN" ]; then
    INIT_ARGS+=(--listen "$LISTEN")
  fi
  if [ -n "$MIN_FREE_DISK" ]; then
    INIT_ARGS+=(--min-free-disk "$MIN_FREE_DISK")
  fi
  "${STATE_DIR}/current" "${INIT_ARGS[@]}" >/dev/null
else
  # Fail closed if an existing config.json disagrees with the requested execution profile.
  EXISTING_PROFILE="$(sed -n -e 's/.*"profile"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' -e '/"profile"[[:space:]]*:/q' "${STATE_DIR}/config.json")"
  if [ -n "$EXISTING_PROFILE" ] && [ "$EXISTING_PROFILE" != "$PROFILE" ]; then
    echo "Existing worker config at ${STATE_DIR}/config.json uses profile '${EXISTING_PROFILE}', not requested '${PROFILE}'." >&2
    exit 1
  fi
fi

if [ "$REGISTER_SERVICE" = "1" ]; then
  if [ "$OS" = "darwin" ]; then
    PLIST="$HOME/Library/LaunchAgents/com.terranlabs.vorteo.node.plist"
    mkdir -p "$(dirname "$PLIST")"
    "${STATE_DIR}/current" service --state "$STATE_DIR" --binary "${STATE_DIR}/current" \
      --home "$HOME" --tmpdir "${TMPDIR:-$HOME/.tmp}" > "$PLIST"
    if launchctl print "gui/$(id -u)" >/dev/null 2>&1; then
      launchctl bootout "gui/$(id -u)/com.terranlabs.vorteo.node" 2>/dev/null || true
      launchctl bootstrap "gui/$(id -u)" "$PLIST"
      echo "Registered LaunchAgent: ${PLIST}"
    else
      echo "Wrote LaunchAgent plist to ${PLIST}, but no macOS Aqua GUI session (gui/$(id -u)) is active (headless SSH)." >&2
      echo "For unattended headless boot on macOS, install a system LaunchDaemon instead:" >&2
      echo "  sudo ${STATE_DIR}/current service --system --user $(id -un) --group $(id -gn) --home ${HOME} --tmpdir ${TMPDIR:-$HOME/.tmp} --state ${STATE_DIR} --binary ${STATE_DIR}/current > /Library/LaunchDaemons/com.terranlabs.vorteo.node.$(id -un).plist" >&2
      echo "  sudo launchctl bootstrap system /Library/LaunchDaemons/com.terranlabs.vorteo.node.$(id -un).plist" >&2
    fi
  elif [ "$OS" = "linux" ] && command -v systemctl >/dev/null 2>&1; then
    UNIT="$HOME/.config/systemd/user/vorteo-node.service"
    mkdir -p "$(dirname "$UNIT")"
    "${STATE_DIR}/current" service --state "$STATE_DIR" --binary "${STATE_DIR}/current" \
      --home "$HOME" --tmpdir "${TMPDIR:-$HOME/.tmp}" > "$UNIT"
    systemctl --user daemon-reload
    systemctl --user enable --now vorteo-node.service
    echo "Registered systemd user service: ${UNIT}"
  fi
fi

echo ""
echo "vorteo-worker ${VERSION} installed at ${WORKER_LINK} (compat alias: ${BIN_LINK})"
echo "Next step: link this machine to your Vorteo Host from Settings -> System -> Workers:"
echo "  ${WORKER_LINK} link <pairing-token>"
