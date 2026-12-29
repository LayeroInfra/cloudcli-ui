#!/bin/bash
# Build the public update for Macs that already have a workspace runtime.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
REPO=$(git -C "$ROOT" rev-parse --show-toplevel)
VERSION=$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$ROOT/app/Companion.app/Contents/Info.plist")
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 2
[[ $(uname -sm) == 'Darwin arm64' ]] || { echo 'Requires Apple Silicon macOS' >&2; exit 1; }
"$ROOT/bin/build-app.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
bundle="$tmp/Layero Workspace"
share="$bundle/cloudcli-companion"
app="$bundle/Layero Workspace.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$share"
install -m 755 "$ROOT/app/Companion.app/Contents/MacOS/companion" "$app/Contents/MacOS/"
install -m 644 "$ROOT/app/Companion.app/Contents/Info.plist" "$app/Contents/"
install -m 644 "$ROOT/app/Companion.app/Contents/Resources/AppIcon.icns" "$app/Contents/Resources/"
# Select repository-managed scripts only. Never copy an installed share directory.
git -C "$REPO" archive HEAD companion/bin companion/app/signin | tar -xf - -C "$tmp"
mv "$tmp/companion/bin" "$share/bin"
npm ci --prefix "$share/bin/device" --no-audit --no-fund --ignore-scripts
chmod +x "$share/bin/device/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper"
mkdir -p "$share/app"
mv "$tmp/companion/app/signin" "$share/app/signin"
ditto "$app" "$share/app/Companion.app"
install -m 644 "$REPO/infra/versions.env" "$share/versions.env"
install -m 644 "$REPO/infra/lib/fetch.sh" "$share/bin/lib/fetch.sh"
mkdir -p "$ROOT/dist"
out="$ROOT/dist/Layero-Workspace-$VERSION-macos-arm64.zip"
ditto -c -k --keepParent "$bundle" "$tmp/update.zip"
unzip -p "$tmp/update.zip" "Layero Workspace/cloudcli-companion/app/signin/index.html" | cmp - "$ROOT/app/signin/index.html"
mv -f "$tmp/update.zip" "$out"
echo "$out"
