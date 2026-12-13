#!/bin/bash
# Builds the menu bar app: macos/build/Clod AI.app (Apple Silicon + Intel).
# Needs the Xcode command line tools (xcode-select --install). Nothing is downloaded.
#   build.sh            development build: runs the server from this project folder (recorded in Info.plist)
#   build.sh --release  release build: carries the server inside the app, and makes
#                       macos/build/Clod-AI-<version>-macOS.dmg
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(cd ../.. && pwd)"
OUT="$ROOT/macos/build"
APP="$OUT/Clod AI.app"
VERSION="1.0.0"
RELEASE=""; [ "${1:-}" = "--release" ] && RELEASE=1

rm -rf "$APP" "$OUT/tmp"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$OUT/tmp"

# Universal binary, macOS 12 and up
for arch in arm64 x86_64; do
  swiftc -O -target "$arch-apple-macos12" -o "$OUT/tmp/ClodAI-$arch" ClodAI.swift
done
lipo -create -output "$APP/Contents/MacOS/Clod AI" "$OUT/tmp/ClodAI-arm64" "$OUT/tmp/ClodAI-x86_64"

# App icon from the shared 512 px PNG (the clay spark swirl with the "clod" wordmark)
ICONSET="$OUT/tmp/AppIcon.iconset"
mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
  sips -z $s $s "$ROOT/icons/icon-512.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  d=$((s * 2)); [ $d -le 512 ] && sips -z $d $d "$ROOT/icons/icon-512.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
cp "$ROOT/icons/icon-512.png" "$ICONSET/icon_256x256@2x.png"
iconutil -c icns -o "$APP/Contents/Resources/AppIcon.icns" "$ICONSET"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Clod AI</string>
  <key>CFBundleDisplayName</key><string>Clod AI</string>
  <key>CFBundleIdentifier</key><string>local.clodai.menubar</string>
  <key>CFBundleExecutable</key><string>Clod AI</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
$([ -z "$RELEASE" ] && echo "  <key>ClodProjectDir</key><string>$ROOT</string>")
</dict>
</plist>
PLIST

# Release: the server, page and icons go inside the app (Resources/app), with the first-run setup script
if [ -n "$RELEASE" ]; then
  mkdir -p "$APP/Contents/Resources/app/icons"
  cp "$ROOT"/{server.js,library.js,platform.js,index.html,LICENSE} "$APP/Contents/Resources/app/"
  cp "$ROOT"/icons/*.png "$ROOT"/icons/*.ico "$APP/Contents/Resources/app/icons/"
fi
cp setup.command "$APP/Contents/Resources/setup.command"

# Ad-hoc signature (not notarized): macOS asks to confirm the first open of a downloaded copy
xattr -cr "$APP"   # Finder metadata (common in ~/Documents) blocks signing
codesign --force --sign - "$APP"
rm -rf "$OUT/tmp"
echo "Built: $APP"

# Release: a .dmg with the app and a shortcut to Applications to drag it into
if [ -n "$RELEASE" ]; then
  DMG="$OUT/Clod-AI-$VERSION-macOS.dmg"
  STAGE="$OUT/dmg"
  rm -rf "$STAGE" "$DMG"
  mkdir -p "$STAGE"
  cp -R "$APP" "$STAGE/"
  ln -s /Applications "$STAGE/Applications"
  hdiutil create -volname "Clod AI $VERSION" -srcfolder "$STAGE" -fs HFS+ -format UDZO -ov "$DMG" >/dev/null
  rm -rf "$STAGE"
  echo "Built: $DMG"
fi
