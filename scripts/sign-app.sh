#!/usr/bin/env bash
# Local ad hoc release. Tauri applies the app's audio entitlement to every embedded
# executable. Sign the original sidecar separately, then seal only the UI with it.
set -euo pipefail
cd "$(dirname "$0")/.."
app="apps/desktop/src-tauri/target/release/bundle/macos/EMP.app"
triple="$(rustc -vV | sed -n 's/^host: //p')"
daemon="$app/Contents/MacOS/empd"
cp "apps/desktop/src-tauri/binaries/empd-$triple" "$daemon"
codesign --force --sign - --options runtime --timestamp=none "$daemon"
codesign --force --sign - --options runtime --timestamp=none \
  --entitlements apps/desktop/src-tauri/Entitlements.plist "$app"
codesign --verify --strict --deep "$app"
