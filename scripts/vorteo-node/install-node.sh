#!/usr/bin/env bash
# Unified Vorteo Node installer (macOS + Linux).
# Downloads and SHA-256-verifies vorteo-node, installs the versioned binary under
# ~/.vorteo-node/releases/<ver>/vorteo-node with symlinks in ~/.local/bin, and
# hands off to `vorteo-node install` for the animated Matrix banner, interactive
# or agent-mode setup, Steward governor detection, and in-place upgrades.
set -euo pipefail

REPO="${VORTEO_NODE_REPO:-${VORTEO_WORKER_REPO:-terran-labs/vorteo}}"
CHANNEL="${VORTEO_NODE_CHANNEL:-${VORTEO_WORKER_CHANNEL:-beta}}"
STATE_DIR="${VORTEO_NODE_STATE:-${VORTEO_WORKER_STATE:-$HOME/.vorteo-node}}"
PROFILE="${VORTEO_NODE_PROFILE:-${VORTEO_WORKER_PROFILE:-}}"
ROOTS="${VORTEO_NODE_ROOTS:-${VORTEO_WORKER_ROOTS:-}}"
LISTEN="${VORTEO_NODE_LISTEN:-${VORTEO_WORKER_LISTEN:-}}"
GOVERNOR="${VORTEO_NODE_GOVERNOR:-${VORTEO_WORKER_GOVERNOR:-auto}}"
MIN_FREE_DISK="${VORTEO_NODE_MIN_FREE_DISK:-${VORTEO_WORKER_MIN_FREE_DISK:-}}"
PAIR_TOKEN="${VORTEO_NODE_PAIR:-${VORTEO_WORKER_PAIR:-}}"
NAME="${VORTEO_NODE_NAME:-${VORTEO_WORKER_NAME:-}}"
BIN_LINK="${VORTEO_NODE_BIN:-${VORTEO_WORKER_BIN:-$HOME/.local/bin/vorteo-node}}"
TAG="${VORTEO_NODE_TAG:-${VORTEO_WORKER_TAG:-}}"
PAYLOAD_DIR="${VORTEO_NODE_PAYLOAD_DIR:-${VORTEO_WORKER_PAYLOAD_DIR:-}}"
PAYLOAD_URL="${VORTEO_NODE_PAYLOAD_URL:-${VORTEO_WORKER_PAYLOAD_URL:-}}"
PINNED_VERSION="${VORTEO_NODE_VERSION:-${VORTEO_WORKER_VERSION:-}}"
PINNED_SHA256="${VORTEO_NODE_SHA256:-${VORTEO_WORKER_SHA256:-}}"
LOCAL_BINARY="${VORTEO_NODE_BINARY:-${VORTEO_WORKER_BINARY:-}}"
REGISTER_SERVICE="${VORTEO_NODE_REGISTER_SERVICE:-1}"
INSTALL_MENUBAR="${VORTEO_NODE_MENU_BAR:-${VORTEO_WORKER_MENU_BAR:-auto}}"
INSTALL_TRAY="${VORTEO_NODE_TRAY:-0}"

YES_FLAG=0
NON_INTERACTIVE=0
DEMO_MODE=0
UPGRADE_MODE=0
REPAIR_MODE=0
UNINSTALL_MODE=0
PURGE_MODE=0

usage() {
  cat <<'EOF'
Vorteo Node Installer: zero-root, mTLS-pinned remote and burst execution daemon

Usage: install-node.sh [options]

Modes:
  (default)                 Interactive setup (or in-place upgrade if already installed)
  --yes, -y                 Accept smart defaults without prompting
  --non-interactive         Emit structured agent questions and exit 3 when input is needed
  --demo                    Preview the animated Matrix installer without making changes
  --upgrade                 Upgrade an existing Node in place (preserves identity, peers, audit)
  --repair                  Refresh background service registration and verify live health
  --uninstall               Stop and unregister the background Node service
  --purge                   With --uninstall, also remove the Node state directory

Node configuration:
  --name <label>            Human-friendly Node name (default: machine hostname)
  --profile <mode>          full-user (default, shell + files) | scoped-user (files only)
  --roots <dirs>            Comma-separated allowed directories (required for scoped-user)
  --listen <host:port|none> Inbound mTLS address (default: 0.0.0.0:9443, or 'none' for outbound)
  --governor <mode>         auto (default: enables steward if detected) | steward | none
  --min-free-disk <size>    OS free-disk safety floor (e.g. 20G, 60GiB; 0 disables)
  --pair <vnode1.token>     Immediately link to a Vorteo Host during installation
  --state <dir>             Private state directory (default: ~/.vorteo-node)
  --bin <path>              Destination binary symlink (default: ~/.local/bin/vorteo-node)
  --no-service              Skip LaunchAgent / systemd user service registration
  --menu-bar                Install macOS menu bar status monitor (default on macOS)
  --no-menu-bar             Skip macOS menu bar status monitor installation
  --tray                    Install the optional Linux desktop tray monitor (off unless passed)
  --no-tray                 Skip Linux desktop tray monitor installation

Artifact source:
  --channel <beta|stable>   Release channel (default: beta)
  --tag <release-tag>       Explicit GitHub release tag (e.g. node-26.12.15-beta.12)
  --payload-dir <dir>       Install from a staged payload dir with SHA256SUMS.txt + VERSION
  --payload-url <base-url>  Install from a pinned base URL serving binary + SHA256SUMS.txt
  --version <ver>           Pinned Node version (required with --payload-url)
  --sha256 <64-hex>         Expected SHA-256 digest pin for the target binary
  --binary <local-path>     Install from an already-verified local binary file
  -h, --help                Show this help
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --name)
      [ "$#" -ge 2 ] || { echo "Missing value for --name" >&2; exit 2; }
      NAME="$2"; shift 2 ;;
    --name=*) NAME="${1#*=}"; shift ;;
    --profile)
      [ "$#" -ge 2 ] || { echo "Missing value for --profile" >&2; exit 2; }
      PROFILE="$2"; shift 2 ;;
    --profile=*) PROFILE="${1#*=}"; shift ;;
    --roots)
      [ "$#" -ge 2 ] || { echo "Missing value for --roots" >&2; exit 2; }
      ROOTS="$2"; shift 2 ;;
    --roots=*) ROOTS="${1#*=}"; shift ;;
    --listen)
      [ "$#" -ge 2 ] || { echo "Missing value for --listen" >&2; exit 2; }
      LISTEN="$2"; shift 2 ;;
    --listen=*) LISTEN="${1#*=}"; shift ;;
    --governor)
      [ "$#" -ge 2 ] || { echo "Missing value for --governor" >&2; exit 2; }
      GOVERNOR="$2"; shift 2 ;;
    --governor=*) GOVERNOR="${1#*=}"; shift ;;
    --min-free-disk)
      [ "$#" -ge 2 ] || { echo "Missing value for --min-free-disk" >&2; exit 2; }
      MIN_FREE_DISK="$2"; shift 2 ;;
    --min-free-disk=*) MIN_FREE_DISK="${1#*=}"; shift ;;
    --pair)
      [ "$#" -ge 2 ] || { echo "Missing value for --pair" >&2; exit 2; }
      PAIR_TOKEN="$2"; shift 2 ;;
    --pair=*) PAIR_TOKEN="${1#*=}"; shift ;;
    --state)
      [ "$#" -ge 2 ] || { echo "Missing value for --state" >&2; exit 2; }
      STATE_DIR="$2"; shift 2 ;;
    --state=*) STATE_DIR="${1#*=}"; shift ;;
    --bin)
      [ "$#" -ge 2 ] || { echo "Missing value for --bin" >&2; exit 2; }
      BIN_LINK="$2"; shift 2 ;;
    --bin=*) BIN_LINK="${1#*=}"; shift ;;
    --channel)
      [ "$#" -ge 2 ] || { echo "Missing value for --channel" >&2; exit 2; }
      CHANNEL="$2"; shift 2 ;;
    --channel=*) CHANNEL="${1#*=}"; shift ;;
    --tag)
      [ "$#" -ge 2 ] || { echo "Missing value for --tag" >&2; exit 2; }
      TAG="$2"; shift 2 ;;
    --tag=*) TAG="${1#*=}"; shift ;;
    --payload-dir)
      [ "$#" -ge 2 ] || { echo "Missing value for --payload-dir" >&2; exit 2; }
      PAYLOAD_DIR="$2"; shift 2 ;;
    --payload-dir=*) PAYLOAD_DIR="${1#*=}"; shift ;;
    --payload-url)
      [ "$#" -ge 2 ] || { echo "Missing value for --payload-url" >&2; exit 2; }
      PAYLOAD_URL="$2"; shift 2 ;;
    --payload-url=*) PAYLOAD_URL="${1#*=}"; shift ;;
    --version)
      [ "$#" -ge 2 ] || { echo "Missing value for --version" >&2; exit 2; }
      PINNED_VERSION="$2"; shift 2 ;;
    --version=*) PINNED_VERSION="${1#*=}"; shift ;;
    --sha256)
      [ "$#" -ge 2 ] || { echo "Missing value for --sha256" >&2; exit 2; }
      PINNED_SHA256="$2"; shift 2 ;;
    --sha256=*) PINNED_SHA256="${1#*=}"; shift ;;
    --binary)
      [ "$#" -ge 2 ] || { echo "Missing value for --binary" >&2; exit 2; }
      LOCAL_BINARY="$2"; shift 2 ;;
    --binary=*) LOCAL_BINARY="${1#*=}"; shift ;;
    --yes|-y) YES_FLAG=1; shift ;;
    --non-interactive) NON_INTERACTIVE=1; shift ;;
    --demo) DEMO_MODE=1; shift ;;
    --upgrade) UPGRADE_MODE=1; shift ;;
    --repair) REPAIR_MODE=1; shift ;;
    --uninstall) UNINSTALL_MODE=1; shift ;;
    --purge) PURGE_MODE=1; shift ;;
    --no-service) REGISTER_SERVICE="0"; shift ;;
    --menu-bar) INSTALL_MENUBAR="1"; shift ;;
    --no-menu-bar) INSTALL_MENUBAR="0"; shift ;;
    --tray) INSTALL_TRAY="1"; shift ;;
    --no-tray) INSTALL_TRAY="0"; shift ;;
    -h|--help) usage; exit 0 ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2 ;;
  esac
done

if [ -n "$PROFILE" ]; then
  case "$PROFILE" in
    full-user|scoped-user) ;;
    *)
      echo "Invalid --profile '${PROFILE}': must be full-user or scoped-user (run one unprivileged full-user Node per OS user on shared machines)." >&2
      exit 2 ;;
  esac
  if [ "$PROFILE" = "scoped-user" ] && [ -z "$ROOTS" ]; then
    echo "Refusing --profile scoped-user without explicit --roots <comma-separated-dirs>." >&2
    exit 2
  fi
fi

case "$CHANNEL" in
  beta|stable) ;;
  *)
    echo "Invalid --channel '${CHANNEL}': must be beta or stable." >&2
    exit 2 ;;
esac

case "$GOVERNOR" in
  auto|none|steward) ;;
  *)
    echo "Invalid --governor '${GOVERNOR}': must be auto, none, or steward." >&2
    exit 2 ;;
esac

# Reattach /dev/tty for interactive prompts when invoked via `curl ... | bash`,
# while keeping agents (no terminal, CLAUDECODE, or --non-interactive) fail-closed.
exec_installer() {
  if [ ! -t 0 ] && [ "$NON_INTERACTIVE" != "1" ] && [ -z "${CLAUDECODE-}" ] &&
    { [ -t 1 ] || [ -t 2 ]; } && (exec </dev/tty) 2>/dev/null; then
    exec "$@" </dev/tty
  fi
  exec "$@"
}

if [ "$UNINSTALL_MODE" = "1" ]; then
  if [ -x "${STATE_DIR}/current" ]; then
    UNINSTALL_ARGS=(install --uninstall --state "$STATE_DIR")
    [ "$PURGE_MODE" = "1" ] && UNINSTALL_ARGS+=(--purge)
    exec_installer "${STATE_DIR}/current" "${UNINSTALL_ARGS[@]}"
  fi
  echo "No installed Node binary found at ${STATE_DIR}/current." >&2
  exit 1
fi

if [ "$DEMO_MODE" = "1" ] && [ -z "$PAYLOAD_DIR" ] && [ -z "$PAYLOAD_URL" ] && [ -z "$LOCAL_BINARY" ]; then
  if [ -x "${STATE_DIR}/current" ]; then
    exec_installer "${STATE_DIR}/current" install --demo
  elif command -v vorteo-node >/dev/null 2>&1; then
    exec_installer vorteo-node install --demo
  elif command -v vorteo-worker >/dev/null 2>&1; then
    exec_installer vorteo-worker install --demo
  fi
fi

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

# Records which companion app (menu bar or tray) a release put on this machine, by the hash of
# its executable. Daemon updates replace only an app that still matches this record, so an app
# the owner built locally, or one built from source here, is never overwritten by an update.
record_companion_managed() {
  local exe="$1"
  local sum
  sum="$(sha256_file "$exe" 2>/dev/null)" || return 0
  [ "${#sum}" -eq 64 ] || return 0
  printf '{"executableSha256":"%s"}\n' "$sum" > "${STATE_DIR}/companion-managed.json.tmp" 2>/dev/null &&
    mv -f "${STATE_DIR}/companion-managed.json.tmp" "${STATE_DIR}/companion-managed.json" 2>/dev/null || true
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
PRIMARY_ASSET="vorteo-node-${OS}-${ARCH}"
COMPAT_ASSET="vorteo-worker-${OS}-${ARCH}"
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
    echo "Node payload version mismatch (requested ${PINNED_VERSION}, payload has ${FILE_VERSION})." >&2
    exit 1
  fi
  VERSION="${PINNED_VERSION:-$FILE_VERSION}"
  if [ -z "$VERSION" ]; then
    echo "Pinned version is required for --payload-dir (supply --version or a VERSION file)." >&2
    exit 1
  fi
  if [ -f "${PAYLOAD_DIR}/${PRIMARY_ASSET}" ]; then
    ASSET="$PRIMARY_ASSET"
  elif [ -f "${PAYLOAD_DIR}/${COMPAT_ASSET}" ]; then
    ASSET="$COMPAT_ASSET"
  else
    echo "Node payload binary missing: expected ${PAYLOAD_DIR}/${PRIMARY_ASSET}" >&2
    exit 1
  fi
  CANDIDATE_BIN="${PAYLOAD_DIR}/${ASSET}"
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
  curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt"
  if awk -v f="$PRIMARY_ASSET" '$2 == f || $2 == ("*" f) { found=1; exit } END { exit !found }' "${TMP_DIR}/SHA256SUMS.txt"; then
    ASSET="$PRIMARY_ASSET"
  else
    ASSET="$COMPAT_ASSET"
  fi
  curl -fsSL "${BASE_URL}/${ASSET}" -o "${TMP_DIR}/${ASSET}"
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
  [ -z "$VERSION" ] && VERSION="local"
  SOURCE_BIN="$LOCAL_BINARY"
else
  if [ -z "$TAG" ]; then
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
      [ -n "$TAG" ] && break
      grep -q '"tag_name"' "$RELEASES_JSON" || break
    done
    if [ -z "$TAG" ]; then
      echo "No vorteo-node release found for channel '${CHANNEL}' in ${REPO}." >&2
      exit 1
    fi
  fi
  VERSION="${PINNED_VERSION:-${TAG#node-}}"
  BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"
  curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt"
  if awk -v f="$PRIMARY_ASSET" '$2 == f || $2 == ("*" f) { found=1; exit } END { exit !found }' "${TMP_DIR}/SHA256SUMS.txt"; then
    ASSET="$PRIMARY_ASSET"
  else
    ASSET="$COMPAT_ASSET"
  fi
  curl -fsSL "${BASE_URL}/${ASSET}" -o "${TMP_DIR}/${ASSET}"
  verify_checksums_file "${TMP_DIR}/SHA256SUMS.txt" "${TMP_DIR}/${ASSET}" "$ASSET"
  SOURCE_BIN="${TMP_DIR}/${ASSET}"
fi

if [ "$DEMO_MODE" = "1" ]; then
  chmod +x "$SOURCE_BIN" 2>/dev/null || true
  exec_installer "$SOURCE_BIN" install --demo
fi

# Validate existing Node state BEFORE swapping `current` so an incompatible
# legacy state directory (e.g. multi-tenant-system) never leaves a crash-looping service.
if [ -f "${STATE_DIR}/config.json" ]; then
  EXISTING_PROFILE="$(sed -n -e 's/.*"profile"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' -e '/"profile"[[:space:]]*:/q' "${STATE_DIR}/config.json")"
  if [ "$EXISTING_PROFILE" = "multi-tenant-system" ]; then
    echo "Refusing to upgrade legacy 'multi-tenant-system' Node at ${STATE_DIR}: zero-root vorteo-node runs one unprivileged full-user Node per OS user account. Existing state and service were left untouched." >&2
    exit 1
  fi
  if [ -n "$PROFILE" ] && [ -n "$EXISTING_PROFILE" ] && [ "$EXISTING_PROFILE" != "$PROFILE" ]; then
    echo "Existing Node config at ${STATE_DIR}/config.json uses profile '${EXISTING_PROFILE}', not requested '${PROFILE}'. Leaving current binary untouched." >&2
    exit 1
  fi
fi

RELEASE_DIR="${STATE_DIR}/releases/${VERSION}"
mkdir -p "$STATE_DIR" "$RELEASE_DIR" "$(dirname "$BIN_LINK")"
chmod 700 "$STATE_DIR"
install -m 755 "$SOURCE_BIN" "${RELEASE_DIR}/vorteo-node"
if [ -L "${STATE_DIR}/current" ]; then
  PREV_TARGET="$(readlink "${STATE_DIR}/current" || true)"
  if [ -n "$PREV_TARGET" ] && [ "$(dirname "$PREV_TARGET")" != "$RELEASE_DIR" ]; then
    atomic_symlink "$PREV_TARGET" "${STATE_DIR}/previous"
  fi
fi
atomic_symlink "${RELEASE_DIR}/vorteo-node" "${STATE_DIR}/current"
atomic_symlink "${STATE_DIR}/current" "$BIN_LINK"
for alias_name in vorteo-node vorteo-worker; do
  ALIAS_LINK="$(dirname "$BIN_LINK")/${alias_name}"
  if [ "$ALIAS_LINK" != "$BIN_LINK" ]; then
    atomic_symlink "${STATE_DIR}/current" "$ALIAS_LINK"
  fi
done

INSTALL_ARGS=(install --state "$STATE_DIR" --channel "$CHANNEL" --governor "$GOVERNOR")
[ -n "$NAME" ] && INSTALL_ARGS+=(--name "$NAME")
[ -n "$PROFILE" ] && INSTALL_ARGS+=(--profile "$PROFILE")
[ -n "$ROOTS" ] && INSTALL_ARGS+=(--roots "$ROOTS")
[ -n "$LISTEN" ] && INSTALL_ARGS+=(--listen "$LISTEN")
[ -n "$MIN_FREE_DISK" ] && INSTALL_ARGS+=(--min-free-disk "$MIN_FREE_DISK")
[ -n "$PAIR_TOKEN" ] && INSTALL_ARGS+=(--pair "$PAIR_TOKEN")
[ "$YES_FLAG" = "1" ] && INSTALL_ARGS+=(--yes)
[ "$NON_INTERACTIVE" = "1" ] && INSTALL_ARGS+=(--non-interactive)
[ "$UPGRADE_MODE" = "1" ] && INSTALL_ARGS+=(--upgrade)
[ "$REPAIR_MODE" = "1" ] && INSTALL_ARGS+=(--repair)
[ "$REGISTER_SERVICE" = "0" ] && INSTALL_ARGS+=(--no-service)

# True when every entry of the archive is a plain file or directory under "Vorteo Node.app".
menubar_archive_is_safe() {
  local archive="$1"
  local listing
  listing="$(tar -tvzf "$archive" 2>/dev/null)" || return 1
  [ -n "$listing" ] || return 1
  # First column is the mode string: only regular files (-) and directories (d) are allowed.
  if printf '%s\n' "$listing" | awk '{ t = substr($1, 1, 1); if (t != "-" && t != "d") bad = 1 } END { exit !bad }'; then
    return 1
  fi
  local names
  names="$(tar -tzf "$archive" 2>/dev/null)" || return 1
  printf '%s\n' "$names" | awk '
    { n = $0; sub(/^\.\//, "", n) }
    n == "" { next }
    n ~ /^\// || n ~ /(^|\/)\.\.(\/|$)/ { bad = 1 }
    n != "Vorteo Node.app" && n != "Vorteo Node.app/" && index(n, "Vorteo Node.app/") != 1 { bad = 1 }
    END { exit bad }'
}

# --sha256 pins the daemon binary only. The app's checksum would come from SHA256SUMS.txt, which
# nothing pins, so with a pin (the only way a plain-http payload is accepted) or a non-https
# source, nothing for the menu bar app is downloaded: neither the prebuilt app nor its sources.
menubar_download_is_trusted() {
  if [ -n "$PINNED_SHA256" ]; then
    echo "Note: --sha256 pins only the Node daemon, so no menu bar app was downloaded." >&2
    return 1
  fi
  if [ -z "${PAYLOAD_DIR:-}" ] && [ -n "${BASE_URL:-}" ]; then
    case "$BASE_URL" in
      https://*) ;;
      *)
        echo "Note: the menu bar app is downloaded only from an https release." >&2
        return 1 ;;
    esac
  fi
  return 0
}

# Installs the release's prebuilt, checksum-verified menu bar app. Returns non-zero, after
# saying why, when there is none or it cannot be trusted, so the caller can build from source.
install_prebuilt_macos_menubar() {
  menubar_download_is_trusted || return 1
  local mb_asset="vorteo-node-menubar-darwin-${ARCH}.tar.gz"
  local mb_archive=""
  local sums_file=""
  if [ -n "${PAYLOAD_DIR:-}" ] && [ -f "${PAYLOAD_DIR}/${mb_asset}" ]; then
    mb_archive="${PAYLOAD_DIR}/${mb_asset}"
    sums_file="${PAYLOAD_DIR}/SHA256SUMS.txt"
  elif [ -n "${BASE_URL:-}" ] && [ -f "${TMP_DIR}/SHA256SUMS.txt" ] &&
    awk -v f="$mb_asset" '$2 == f || $2 == ("*" f) { found=1; exit } END { exit !found }' "${TMP_DIR}/SHA256SUMS.txt" &&
    curl -fsSL "${BASE_URL}/${mb_asset}" -o "${TMP_DIR}/${mb_asset}"; then
    mb_archive="${TMP_DIR}/${mb_asset}"
    sums_file="${TMP_DIR}/SHA256SUMS.txt"
  fi
  if [ -z "$mb_archive" ]; then
    echo "Note: this release has no prebuilt menu bar app (${mb_asset})." >&2
    return 1
  fi
  # In a subshell: the daemon is already installed, so a bad app archive must not abort.
  if ! (verify_checksums_file "$sums_file" "$mb_archive" "$mb_asset"); then
    echo "Warning: the prebuilt menu bar app failed SHA-256 verification and was not installed." >&2
    return 1
  fi
  local extract_dir="${TMP_DIR}/menubar-prebuilt"
  rm -rf "$extract_dir"
  mkdir -p "$extract_dir"
  if ! menubar_archive_is_safe "$mb_archive" ||
    ! tar -xzf "$mb_archive" -C "$extract_dir" ||
    [ ! -x "${extract_dir}/Vorteo Node.app/Contents/MacOS/VorteoNodeMenuBar" ]; then
    echo "Warning: the prebuilt menu bar app archive was malformed and was not installed." >&2
    return 1
  fi

  local apps_dir="${HOME}/Applications"
  local live_app="${apps_dir}/Vorteo Node.app"
  mkdir -p "$apps_dir"
  # Retire the legacy login agent and any running copy so only one icon runs.
  launchctl bootout "gui/$(id -u)/com.terranlabs.vorteo.worker-menubar" 2>/dev/null || true
  rm -f "${HOME}/Library/LaunchAgents/com.terranlabs.vorteo.worker-menubar.plist"
  pkill -x VorteoWorkerMenuBar 2>/dev/null || true
  pkill -x VorteoNodeMenuBar 2>/dev/null || true
  rm -rf "${apps_dir}/Vorteo Worker.app" 2>/dev/null || true
  rm -rf "${apps_dir}/.Vorteo Node.app.previous"
  if [ -e "$live_app" ]; then
    mv "$live_app" "${apps_dir}/.Vorteo Node.app.previous"
  fi
  if ! mv "${extract_dir}/Vorteo Node.app" "$live_app"; then
    [ -e "${apps_dir}/.Vorteo Node.app.previous" ] && mv "${apps_dir}/.Vorteo Node.app.previous" "$live_app"
    echo "Warning: the prebuilt menu bar app could not be moved into ~/Applications." >&2
    return 1
  fi
  record_companion_managed "${live_app}/Contents/MacOS/VorteoNodeMenuBar"
  # The app registers its own login entry on first launch; the owner can turn it off there.
  open "$live_app" 2>/dev/null || true
  echo "Installed the prebuilt menu bar monitor at ~/Applications/Vorteo Node.app (ad-hoc signed, not notarized)."
  return 0
}

install_macos_menubar() {
  [ "$OS" = "darwin" ] || return 0
  [ "$REGISTER_SERVICE" = "1" ] || return 0
  [ "$DEMO_MODE" != "1" ] || return 0
  [ "$UNINSTALL_MODE" != "1" ] || return 0

  local want="$INSTALL_MENUBAR"
  if [ "$want" = "auto" ]; then
    # In non-interactive or agent runs, do not silently build/install the menu bar app or
    # register a login LaunchAgent unless --menu-bar was passed explicitly.
    if [ "$NON_INTERACTIVE" = "1" ] || [ -n "${CLAUDECODE-}" ] || { ! [ -t 1 ] && ! [ -t 2 ]; }; then
      want="0"
    else
      want="1"
      if [ "$YES_FLAG" != "1" ] && (exec </dev/tty) 2>/dev/null; then
        printf "\nInstall Vorteo Node menu bar monitor (shows queue/load, pause & battery controls)? [Y/n] "
        local reply=""
        IFS= read -r reply </dev/tty || reply=""
        case "$reply" in
          [nN]|[nN][oO]) want="0" ;;
          *) want="1" ;;
        esac
      fi
    fi
  fi
  [ "$want" = "1" ] || return 0

  # The release's prebuilt app first: it needs no Xcode tools. Building from source is the
  # fallback, and the output says which happened.
  if install_prebuilt_macos_menubar; then
    return 0
  fi

  if ! command -v swiftc >/dev/null 2>&1; then
    echo "Note: no prebuilt menu bar app could be installed and Xcode Command Line Tools (swiftc) are not present, so the optional menu bar monitor was skipped." >&2
    echo "      Run 'xcode-select --install' and rerun this installer to build it from source." >&2
    return 0
  fi
  echo "Building the menu bar monitor from source (no prebuilt app was installed)."

  local menubar_src=""
  local script_dir=""
  if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
    script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    if [ -x "${script_dir}/../../tools/vorteo-node/macos/VorteoWorkerMenuBar/build.sh" ]; then
      menubar_src="${script_dir}/../../tools/vorteo-node/macos/VorteoWorkerMenuBar"
    fi
  fi

  if [ -z "$menubar_src" ] && [ -n "${BASE_URL:-}" ] && [ -f "${TMP_DIR}/SHA256SUMS.txt" ] &&
    menubar_download_is_trusted 2>/dev/null; then
    local mb_asset=""
    for candidate in vorteo-node-menubar-src.tar.gz vorteo-worker-menubar-src.tar.gz; do
      if awk -v f="$candidate" '$2 == f || $2 == ("*" f) { found=1; exit } END { exit !found }' "${TMP_DIR}/SHA256SUMS.txt"; then
        mb_asset="$candidate"
        break
      fi
    done
    if [ -n "$mb_asset" ]; then
      if curl -fsSL "${BASE_URL}/${mb_asset}" -o "${TMP_DIR}/${mb_asset}"; then
        verify_checksums_file "${TMP_DIR}/SHA256SUMS.txt" "${TMP_DIR}/${mb_asset}" "$mb_asset"
        mkdir -p "${TMP_DIR}/menubar-extract"
        tar -xzf "${TMP_DIR}/${mb_asset}" -C "${TMP_DIR}/menubar-extract"
        if [ -x "${TMP_DIR}/menubar-extract/VorteoWorkerMenuBar/build.sh" ]; then
          menubar_src="${TMP_DIR}/menubar-extract/VorteoWorkerMenuBar"
        fi
      fi
    fi
  fi

  if [ -z "$menubar_src" ]; then
    return 0
  fi

  # A source build is not a release's app: updates will leave it alone.
  rm -f "${STATE_DIR}/companion-managed.json"
  echo "Installing Vorteo Node menu bar monitor to ~/Applications/Vorteo Node.app..."
  if bash "${menubar_src}/build.sh" --output "${HOME}/Applications" --version "${VERSION}" --register-login --launch; then
    echo "Menu bar monitor active (opens automatically at login)."
  else
    echo "Warning: menu bar monitor build failed; background Node daemon remains active." >&2
  fi
}

# Rejects archives containing anything other than the single expected top-level entry.
tray_archive_is_safe() {
  local archive="$1"
  local entries
  entries="$(tar -tzf "$archive" 2>/dev/null)" || return 1
  [ "$entries" = "vorteo-node-tray" ] || [ "$entries" = "./vorteo-node-tray" ]
}

# Optional Linux desktop tray monitor (StatusNotifierItem). Opt-in only: it is installed when
# --tray is passed and never otherwise, because it has not yet been run on a real Linux desktop.
# Installed from the release's SHA-256-verified prebuilt archive only; no source-build fallback.
# Nothing here can fail the install: the daemon is already in place, so every problem is a note.
install_linux_tray() {
  [ "$OS" = "linux" ] || return 0
  [ "$DEMO_MODE" != "1" ] || return 0
  [ "$UNINSTALL_MODE" != "1" ] || return 0
  [ "$INSTALL_TRAY" = "1" ] || return 0

  # --sha256 pins the daemon binary only. The tray's checksum would come from SHA256SUMS.txt,
  # which nothing pins, so with a pin (the only way a plain-http payload is accepted) or any
  # non-https source the tray is not installed.
  if [ -n "$PINNED_SHA256" ]; then
    echo "Note: --sha256 pins only the Node daemon, so the tray monitor was not installed. Install it from an https release without --sha256." >&2
    return 0
  fi
  local tray_asset="vorteo-node-tray-linux-${ARCH}.tar.gz"
  local tray_archive=""
  local sums_file=""
  if [ -n "${PAYLOAD_DIR:-}" ] && [ -f "${PAYLOAD_DIR}/${tray_asset}" ]; then
    tray_archive="${PAYLOAD_DIR}/${tray_asset}"
    sums_file="${PAYLOAD_DIR}/SHA256SUMS.txt"
  elif [ -n "${BASE_URL:-}" ]; then
    case "$BASE_URL" in
      https://*) ;;
      *)
        echo "Note: the tray monitor is installed only from an https release; skipping it." >&2
        return 0 ;;
    esac
    if [ -f "${TMP_DIR}/SHA256SUMS.txt" ] &&
      awk -v f="$tray_asset" '$2 == f || $2 == ("*" f) { found=1; exit } END { exit !found }' "${TMP_DIR}/SHA256SUMS.txt" &&
      curl -fsSL "${BASE_URL}/${tray_asset}" -o "${TMP_DIR}/${tray_asset}"; then
      tray_archive="${TMP_DIR}/${tray_asset}"
      sums_file="${TMP_DIR}/SHA256SUMS.txt"
    fi
  fi
  if [ -z "$tray_archive" ]; then
    echo "Note: Linux tray monitor (${tray_asset}) is not in this release; skipping it. The Node daemon is unaffected." >&2
    return 0
  fi
  if ! (verify_checksums_file "$sums_file" "$tray_archive" "$tray_asset"); then
    echo "Warning: Linux tray archive failed SHA-256 verification; skipping the optional tray monitor." >&2
    return 0
  fi

  local extract_dir="${TMP_DIR}/linux-tray"
  if ! mkdir -p "$extract_dir" ||
    ! tray_archive_is_safe "$tray_archive" ||
    ! tar -xzf "$tray_archive" -C "$extract_dir" ||
    [ ! -f "${extract_dir}/vorteo-node-tray" ] || [ -L "${extract_dir}/vorteo-node-tray" ]; then
    echo "Warning: Linux tray archive was malformed; skipping the optional tray monitor." >&2
    return 0
  fi

  local tray_dir="${STATE_DIR}/tray"
  local live_tray="${tray_dir}/vorteo-node-tray"
  local prev_tray="${tray_dir}/.vorteo-node-tray.previous"
  local had_previous="0"
  # Every step that touches the installed tray runs in this guarded subshell, so a late failure
  # (a full disk, a read-only bin directory) is reported and the previous tray put back.
  if ! (
    set -e
    mkdir -p "$tray_dir"
    chmod 755 "${extract_dir}/vorteo-node-tray"
    if [ -f "$live_tray" ]; then
      mv -f "$live_tray" "$prev_tray"
    fi
    mv -f "${extract_dir}/vorteo-node-tray" "$live_tray"
    atomic_symlink "$live_tray" "$(dirname "$BIN_LINK")/vorteo-node-tray"
  ); then
    if [ -f "$prev_tray" ]; then
      mv -f "$prev_tray" "$live_tray" 2>/dev/null || true
      had_previous="1"
    else
      rm -f "$live_tray" 2>/dev/null || true
    fi
    if [ "$had_previous" = "1" ]; then
      echo "Warning: the tray monitor could not be installed; the previous one was put back. The Node daemon is unaffected." >&2
    else
      echo "Warning: the tray monitor could not be installed. The Node daemon is unaffected." >&2
    fi
    return 0
  fi

  record_companion_managed "$live_tray"
  if [ "$REGISTER_SERVICE" != "1" ]; then
    echo "Linux tray monitor installed at ${live_tray} (login entry skipped under --no-service)."
    return 0
  fi
  if ! "$live_tray" --state "$STATE_DIR" --register-autostart >/dev/null 2>&1; then
    echo "Warning: could not write the tray login entry; start it with: ${live_tray}" >&2
  fi
  # A desktop session, not merely DISPLAY: `ssh -X` sets DISPLAY on a headless machine.
  local has_desktop="0"
  if [ -n "${XDG_CURRENT_DESKTOP:-}" ]; then
    has_desktop="1"
  else
    case "${XDG_SESSION_TYPE:-}" in
      x11|wayland) has_desktop="1" ;;
    esac
  fi
  if [ "$has_desktop" = "1" ]; then
    # The tray holds a single-instance lock, so starting it while one runs exits cleanly.
    nohup "$live_tray" --state "$STATE_DIR" >/dev/null 2>&1 &
    echo "Linux tray monitor installed and started (opens at next desktop login too)."
  else
    echo "Linux tray monitor installed at ${live_tray} (opens at next desktop login)."
  fi
}

# macOS menu bar or Linux desktop tray monitor when enabled.
if [ ! -t 0 ] && [ "$NON_INTERACTIVE" != "1" ] && [ -z "${CLAUDECODE-}" ] &&
  { [ -t 1 ] || [ -t 2 ]; } && (exec </dev/tty) 2>/dev/null; then
  "${STATE_DIR}/current" "${INSTALL_ARGS[@]}" </dev/tty
else
  "${STATE_DIR}/current" "${INSTALL_ARGS[@]}"
fi
install_macos_menubar
install_linux_tray
