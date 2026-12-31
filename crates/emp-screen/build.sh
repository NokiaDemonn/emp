#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
src=crates/emp-screen
dest="$PWD/target/release/EMP Screen.app"
export MACOSX_DEPLOYMENT_TARGET=13.0
cargo build --locked --release -p emp-screen
mkdir -p "$dest/Contents/MacOS" "$dest/Contents/Resources"
(
    cd apps/screen-control
    GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -mod=readonly -trimpath -buildvcs=false \
        -ldflags="-H=windowsgui -s -w" -o "$dest/Contents/Resources/EMP-Control.exe" .
)
cp "$src/mac/Info.plist" "$dest/Contents/"
cp apps/desktop/src-tauri/icons/icon.icns "$dest/Contents/Resources/"
cp target/release/emp-screen "$dest/Contents/MacOS/"
swiftc -O -sdk "${SDKROOT:-$(xcrun --show-sdk-path)}" -target "$(uname -m)-apple-macosx13.0" \
    "$src"/mac/*.swift -o "$dest/Contents/MacOS/EMP Screen"
for binary in "$dest/Contents/MacOS/emp-screen" "$dest"; do
    codesign --force --sign - --options runtime --timestamp=none "$binary"
done
codesign --verify --strict --deep "$dest"
echo "$dest"
