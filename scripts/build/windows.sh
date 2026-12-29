#!/bin/bash
# windows.sh: compiles the Windows x86-64 release into build/windows-x64/kit.zip on Linux or macOS.
# Unpack the kit on a Windows machine with the Visual C++ build tools and run link.ps1 there: it links and packages.
# Needs Blood, clang, llvm-rc, unzip and zip.
. "$(dirname "$0")/common.sh"

WORK=build/windows-x64
KIT=$WORK/kit
APP=$KIT/cutboard-$VERSION-windows-x86_64

fetch "$SDL_WINDOWS" "$SDL_WINDOWS_SHA256"
fetch "$ACCESSKIT.zip" "$ACCESSKIT_SHA256" "$ACCESSKIT_URL"
compile windows-x64 "$WORK"

say "resources"
sed "s/@VERSION@/$VERSION/g" packaging/windows/cutboard.manifest > "$WORK/cutboard.manifest"
sed "s/@VERSION@/$VERSION/g; s/@COMMAS@/$(echo "$VERSION" | tr . ,)/g" packaging/windows/cutboard.rc > "$WORK/cutboard.rc"
cp packaging/icon.ico "$WORK/"
(cd "$WORK" && llvm-rc /FO cutboard.res cutboard.rc)

say "kit"
rm -rf "$KIT" "$KIT.zip"
mkdir -p "$APP" "$KIT/objects"
for object in "$WORK"/objects/*.o; do
    name=$(basename "$object")
    cp "$object" "$KIT/objects/${name%.ll.o}.obj"
done
# The MinGW DLL uses only Windows components. The MSVC build needs the VC++ redistributable.
unzip -qjo "build/cache/$ACCESSKIT.zip" "$ACCESSKIT/lib/windows/x86_64/mingw/shared/accesskit.dll" -d "$APP"
if command -v llvm-strip >/dev/null; then llvm-strip --strip-all "$APP/accesskit.dll"; fi
unzip -qjo "build/cache/$SDL_WINDOWS" "SDL3-$SDL_VERSION/lib/x64/SDL3.dll" -d "$APP"
unzip -qjo "build/cache/$SDL_WINDOWS" "SDL3-$SDL_VERSION/lib/x64/SDL3.lib" -d "$KIT"
cp "$WORK/cutboard.res" scripts/build/link.ps1 "$KIT/"
cp packaging/windows/install.* packaging/windows/uninstall.ps1 packaging/icon.ico "$APP/"
assets "$APP"
(cd "$KIT" && zip -qr ../kit.zip .)
ls -l "$KIT.zip"
