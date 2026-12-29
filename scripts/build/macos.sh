#!/bin/bash
# macos.sh: builds dist/cutboard-VERSION-macos-arm64.dmg, holding Cutboard.app with SDL inside, signed ad hoc.
# Runs on an Apple silicon Mac. Needs Blood and the Xcode Command Line Tools.
. "$(dirname "$0")/common.sh"
[ "$(uname -s)" = Darwin ] || { echo "macos.sh runs on macOS" >&2; exit 2; }

WORK=build/macos-arm64
NAME=cutboard-$VERSION-macos-arm64
IMAGE=$WORK/image
APP=$IMAGE/Cutboard.app
CONTENTS=$APP/Contents

fetch "$SDL_MACOS" "$SDL_MACOS_SHA256"
fetch "$ACCESSKIT.zip" "$ACCESSKIT_SHA256" "$ACCESSKIT_URL"
compile macos-arm64 "$WORK"
MINIMUM=$(sed -n 's/^cflags: .*--target=arm64-apple-macosx\([0-9.]*\).*/\1/p' "$WORK/ir/MANIFEST.txt")

say "SDL $SDL_VERSION"
rm -rf "$IMAGE"
mkdir -p "$CONTENTS/MacOS" "$CONTENTS/Resources" "$CONTENTS/Frameworks"
MOUNT=$(mktemp -d)
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$MOUNT" "build/cache/$SDL_MACOS"
trap 'hdiutil detach -quiet "$MOUNT"; rmdir "$MOUNT"' EXIT
FRAMEWORK=$CONTENTS/Frameworks/SDL3.framework
ditto --arch arm64 "$MOUNT/SDL3.xcframework/macos-arm64_x86_64/SDL3.framework" "$FRAMEWORK"
rm -rf "$FRAMEWORK/Headers" "$FRAMEWORK/Versions/A/Headers" "$FRAMEWORK/Versions/A/Resources/CMake"

say "link"
clang -arch arm64 "-mmacosx-version-min=$MINIMUM" -o "$CONTENTS/MacOS/cutboard" "$WORK"/objects/*.o \
    -F "$CONTENTS/Frameworks" -framework SDL3 -framework AppKit -lobjc -Wl,-rpath,@executable_path/../Frameworks -Wl,-dead_strip
strip -x "$CONTENTS/MacOS/cutboard"

say "package $NAME"
sed "s/@VERSION@/$VERSION/g; s/@APP_ID@/$APP_ID/g; s/@MINIMUM@/$MINIMUM/g" packaging/macos/Info.plist > "$CONTENTS/Info.plist"
plutil -lint "$CONTENTS/Info.plist"
cp packaging/icon.icns "$CONTENTS/Resources/"
assets "$CONTENTS/Resources"
unzip -qjo "build/cache/$ACCESSKIT.zip" "$ACCESSKIT/lib/macos/arm64/shared/libaccesskit.dylib" -d "$CONTENTS/Frameworks"
codesign --force --sign - "$CONTENTS/Frameworks/libaccesskit.dylib"
codesign --force --sign - "$FRAMEWORK"
codesign --force --sign - "$APP"
codesign --verify --deep --strict "$APP"

ln -s /Applications "$IMAGE/Applications"
mkdir -p dist
hdiutil create -quiet -ov -fs HFS+ -format UDZO -volname Cutboard -srcfolder "$IMAGE" "dist/$NAME.dmg"
ls -l "dist/$NAME.dmg"
