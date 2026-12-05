#!/bin/bash
# Builds two apps from one universal binary and a .pkg installer:
#   build/Яндекс Музыка UnCensored.app — запускатель: включает мод, открывает
#                                         Яндекс Музыку, виден в Доке, пока она открыта, и выключает мод после выхода
#   build/YMUC Setup.app               — ручное управление модом + CLI
#   build/Yandex-Music-UnCensored-macOS.pkg (stable name: the self-updater looks for it)
# Needs Xcode Command Line Tools.
set -euo pipefail
cd "$(dirname "$0")"
VERSION="0.4.2.12"
LAUNCHER="Яндекс Музыка UnCensored.app"
SETUP="YMUC Setup.app"
rm -rf build && mkdir -p build/obj

# --- binary (arm64 + x86_64) ---
for arch in arm64 x86_64; do
  swiftc -O -parse-as-library -target "$arch-apple-macos13.0" Sources/*.swift -o "build/obj/ymuc-$arch" 2>&1 \
    | grep -v "libswiftCompatibilityPacks" || true
done
lipo -create build/obj/ymuc-arm64 build/obj/ymuc-x86_64 -output build/obj/ymuc

# --- icons ---
make_icns() { # $1 variant, $2 output .icns
  local png="Resources/icon-$1.png" set="build/obj/$1.iconset"
  [ -f "$png" ] || swift tools/make-icon.swift "$png" "$1" >/dev/null
  mkdir -p "$set"
  for s in 16 32 128 256 512; do
    sips -z $s $s "$png" --out "$set/icon_${s}x${s}.png" >/dev/null
    sips -z $((s*2)) $((s*2)) "$png" --out "$set/icon_${s}x${s}@2x.png" >/dev/null
  done
  iconutil -c icns "$set" -o "$2"
}

# --- app bundles ---
make_app() { # $1 bundle name, $2 executable name, $3 bundle id, $4 icon variant, $5 extra plist keys
  local app="build/$1"
  mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
  cp build/obj/ymuc "$app/Contents/MacOS/$2"
  cp -R payload "$app/Contents/Resources/payload"
  # The mod reads its own version for the self-updater (payload/service/updater.cjs).
  printf '{"version":"%s"}\n' "$VERSION" > "$app/Contents/Resources/payload/ymuc-version.json"
  find "$app" -name .DS_Store -delete
  make_icns "$4" "$app/Contents/Resources/AppIcon.icns"
  cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>${1%.app}</string>
  <key>CFBundleDisplayName</key><string>${1%.app}</string>
  <key>CFBundleIdentifier</key><string>$3</string>
  <key>CFBundleExecutable</key><string>$2</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.music</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSHumanReadableCopyright</key><string>Неофициальная модификация, не связана с Яндексом.</string>
  $5
</dict></plist>
PLIST
  codesign --force --deep --sign - "$app" >/dev/null 2>&1
}
make_app "$LAUNCHER" "YMUC Launcher" "io.github.ymuc.launcher" launcher \
  "<key>YMUCRole</key><string>launcher</string>"
make_app "$SETUP" "YMUC Setup" "io.github.ymuc.setup" setup ""
ln -sf "$SETUP/Contents/MacOS/YMUC Setup" build/ymuc-setup

# --- .pkg installer ---
ROOT=build/obj/pkgroot
mkdir -p "$ROOT/Applications"
ditto "build/$LAUNCHER" "$ROOT/Applications/$LAUNCHER"
ditto "build/$SETUP" "$ROOT/Applications/$SETUP"
# No extended attributes / AppleDouble "._*" files inside the package.
export COPYFILE_DISABLE=1
xattr -cr "$ROOT"
codesign --verify --deep --strict "$ROOT/Applications/$LAUNCHER" "$ROOT/Applications/$SETUP"
pkgbuild --analyze --root "$ROOT" build/obj/components.plist >/dev/null
# Always install into /Applications, never "relocate" onto another copy of the app.
plutil -replace 0.BundleIsRelocatable -bool NO build/obj/components.plist
plutil -replace 1.BundleIsRelocatable -bool NO build/obj/components.plist
pkgbuild --root "$ROOT" --component-plist build/obj/components.plist --install-location / \
  --identifier io.github.ymuc.pkg --version "$VERSION" build/obj/ymuc-component.pkg >/dev/null
mkdir -p build/obj/res
cp installer/*.html build/obj/res/
sips -z 256 256 Resources/icon-launcher.png --out build/obj/res/background.png >/dev/null
cat > build/obj/distribution.xml <<XML
<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
  <title>Yandex Music UnCensored $VERSION</title>
  <welcome file="welcome.html" mime-type="text/html"/>
  <conclusion file="conclusion.html" mime-type="text/html"/>
  <background file="background.png" alignment="bottomleft" scaling="none" mime-type="image/png"/>
  <background-darkAqua file="background.png" alignment="bottomleft" scaling="none" mime-type="image/png"/>
  <options customize="never" require-scripts="false" hostArchitectures="arm64,x86_64"/>
  <domains enable_anywhere="false" enable_currentUserHome="false" enable_localSystem="true"/>
  <allowed-os-versions><os-version min="13.0"/></allowed-os-versions>
  <choices-outline><line choice="default"/></choices-outline>
  <choice id="default" title="Yandex Music UnCensored"><pkg-ref id="io.github.ymuc.pkg"/></choice>
  <pkg-ref id="io.github.ymuc.pkg" version="$VERSION">ymuc-component.pkg</pkg-ref>
</installer-gui-script>
XML
productbuild --distribution build/obj/distribution.xml --resources build/obj/res --package-path build/obj \
  "build/Yandex-Music-UnCensored-macOS.pkg" >/dev/null
echo "Готово:"
ls -1 build | grep -v obj
