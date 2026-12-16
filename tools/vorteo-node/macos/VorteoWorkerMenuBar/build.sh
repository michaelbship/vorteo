#!/usr/bin/env bash
# Builds the native macOS SwiftUI Menu Bar companion app (Vorteo Node.app)
# using Apple's system swiftc (zero Xcode project or third-party dependencies).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../../.." 2>/dev/null && pwd || true)"
OUT_DIR="${HOME}/Applications"
VERSION="${VORTEO_NODE_VERSION:-${VORTEO_WORKER_VERSION:-26.12.15}}"
LAUNCH=0
REGISTER_LOGIN=0
SWIFT_TARGET=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --output) OUT_DIR="$2"; shift 2 ;;
    --output=*) OUT_DIR="${1#*=}"; shift ;;
    --version) VERSION="$2"; shift 2 ;;
    --version=*) VERSION="${1#*=}"; shift ;;
    --target) SWIFT_TARGET="$2"; shift 2 ;;
    --target=*) SWIFT_TARGET="${1#*=}"; shift ;;
    --launch) LAUNCH=1; shift ;;
    --register-login) REGISTER_LOGIN=1; shift ;;
    -h|--help)
      echo "Usage: build.sh [--output <dir>] [--version <ver>] [--target <triple>] [--launch] [--register-login]"
      exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

APP_BUNDLE="${OUT_DIR}/Vorteo Node.app"
CONTENTS="${APP_BUNDLE}/Contents"
MACOS_DIR="${CONTENTS}/MacOS"
RES_DIR="${CONTENTS}/Resources"
BIN_PATH="${MACOS_DIR}/VorteoNodeMenuBar"

mkdir -p "${MACOS_DIR}" "${RES_DIR}"

# Embed Vorteo brand logos (from bundled Assets/ in release tarball or repo packages/app/assets/brand).
for img in vorteo-color.png vorteo-dark.png; do
  if [ -f "${SCRIPT_DIR}/Assets/${img}" ]; then
    cp "${SCRIPT_DIR}/Assets/${img}" "${RES_DIR}/${img}"
  elif [ -n "${REPO_ROOT}" ] && [ -f "${REPO_ROOT}/packages/app/assets/brand/${img}" ]; then
    cp "${REPO_ROOT}/packages/app/assets/brand/${img}" "${RES_DIR}/${img}"
  fi
done

SWIFTC_ARGS=(-O -parse-as-library -framework SwiftUI -framework AppKit -framework Foundation)
if [ -n "${SWIFT_TARGET}" ]; then
  SWIFTC_ARGS+=(-target "${SWIFT_TARGET}")
fi
swiftc \
  "${SWIFTC_ARGS[@]}" \
  -o "${BIN_PATH}" \
  "${SCRIPT_DIR}/Sources/AuditHistory.swift" \
  "${SCRIPT_DIR}/Sources/Models.swift" \
  "${SCRIPT_DIR}/Sources/UnixHTTPClient.swift" \
  "${SCRIPT_DIR}/Sources/LaunchAgentController.swift" \
  "${SCRIPT_DIR}/Sources/WorkerViewModel.swift" \
  "${SCRIPT_DIR}/Sources/VorteoWorkerMenuBarApp.swift"

cat > "${CONTENTS}/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleExecutable</key><string>VorteoNodeMenuBar</string>
  <key>CFBundleIdentifier</key><string>com.terranlabs.vorteo.node-menubar</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>Vorteo Node</string>
  <key>CFBundleDisplayName</key><string>Vorteo Node</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleVersion</key><string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
EOF

# Ad-hoc sign so macOS permits LaunchAgent startup cleanly on Apple Silicon.
codesign --force --deep --sign - "${APP_BUNDLE}" >/dev/null 2>&1 || true

echo "Built ${APP_BUNDLE}"

retire_legacy_menubar_agent() {
  local la_dir="${HOME}/Library/LaunchAgents"
  # Retire legacy worker-menubar login agent cleanly so only one icon runs and no
  # dangling plist points at the removed legacy bundle.
  launchctl bootout "gui/$(id -u)/com.terranlabs.vorteo.worker-menubar" 2>/dev/null || true
  rm -f "${la_dir}/com.terranlabs.vorteo.worker-menubar.plist"
}

if [ "$REGISTER_LOGIN" = "1" ]; then
  LA_DIR="${HOME}/Library/LaunchAgents"
  retire_legacy_menubar_agent
  PLIST="${LA_DIR}/com.terranlabs.vorteo.node-menubar.plist"
  mkdir -p "${LA_DIR}"
  cat > "${PLIST}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.terranlabs.vorteo.node-menubar</string>
  <key>ProgramArguments</key>
  <array>
    <string>${BIN_PATH}</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><false/>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
EOF
  launchctl bootout "gui/$(id -u)/com.terranlabs.vorteo.node-menubar" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "${PLIST}" 2>/dev/null || true
fi

if [ "$LAUNCH" = "1" ]; then
  retire_legacy_menubar_agent
  pkill -x VorteoWorkerMenuBar 2>/dev/null || true
  pkill -x VorteoNodeMenuBar 2>/dev/null || true
  rm -rf "${OUT_DIR}/Vorteo Worker.app" 2>/dev/null || true
  sleep 0.2
  open "${APP_BUNDLE}"
  echo "Launched ${APP_BUNDLE}"
fi
