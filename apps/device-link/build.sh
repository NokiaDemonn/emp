#!/usr/bin/env bash
# Cross-build the foreground Windows helper with the same UI as the Mac.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
out="${1:-$root/apps/device-link/dist/EMP Link Phone.exe}"
if [[ "$out" != /* ]]; then out="$PWD/$out"; fi
mkdir -p "$(dirname "$out")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cd "$root"
npm run build -w @emp/desktop
grep -Fq '<head>' apps/desktop/dist/index.html
mkdir -p "$work/web"
cp apps/device-link/{go.mod,go.sum,*.go} "$work/"
cp -R apps/desktop/dist "$work/web/"
(
  cd "$work"
  GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -mod=readonly -trimpath -buildvcs=false -o "$out" .
)
