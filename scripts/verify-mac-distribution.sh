#!/usr/bin/env bash
# Public release check. Local development builds do not run this automatically.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
test "${GITHUB_REF_NAME:-v$version}" = "v$version" || { echo "Tag and package version differ" >&2; exit 1; }
mount=$(mktemp -d)
mounted=0
cleanup() {
  if [ "$mounted" = 1 ]; then hdiutil detach "$mount" >/dev/null; fi
  rmdir "$mount"
}
trap cleanup EXIT
for arch in arm64 x64; do
  dmg="release/OrbitSSH-$version-mac-$arch.dmg"
  hdiutil verify "$dmg" >/dev/null
  hdiutil attach "$dmg" -readonly -nobrowse -mountpoint "$mount" >/dev/null
  mounted=1
  app="$mount/OrbitSSH.app"
  test "$(/usr/libexec/PlistBuddy -c Print:CFBundleShortVersionString "$app/Contents/Info.plist")" = "$version"
  cpu=$arch
  if [ "$cpu" = x64 ]; then cpu=x86_64; fi
  lipo "$app/Contents/MacOS/OrbitSSH" -verify_arch "$cpu"
  codesign --verify --strict --deep "$app"
  if ! codesign -dv --verbose=4 "$app" 2>&1 | grep '^Authority=Developer ID Application:' >/dev/null; then
    echo "Missing Developer ID Application signature for $arch" >&2
    exit 1
  fi
  xcrun stapler validate "$app"
  spctl --assess --type execute --verbose "$app"
  hdiutil detach "$mount" >/dev/null
  mounted=0
done
node scripts/verify-mac-updates.cjs
