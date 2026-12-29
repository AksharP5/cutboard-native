#!/bin/sh
# install.sh [PREFIX]: adds Cutboard to the menu, opens .excalidraw files with it and puts `cutboard` in PREFIX/bin.
# PREFIX is ~/.local unless given. The folder also runs in place: ./cutboard
set -eu
here=$(cd "$(dirname "$0")" && pwd)
prefix=${1:-$HOME/.local}
mkdir -p "$prefix/lib" "$prefix/bin" "$prefix/share"
prefix=$(cd "$prefix" && pwd)
app=$prefix/lib/cutboard

if [ -e "$app" ] && [ ! -f "$app/installed-files" ]; then
    echo "$app exists and is not a Cutboard installation" >&2
    exit 1
fi
if [ -e "$prefix/bin/cutboard" ] && [ "$(readlink "$prefix/bin/cutboard" || true)" != "$app/cutboard" ]; then
    echo "$prefix/bin/cutboard exists and is not this program" >&2
    exit 1
fi

# Keep both copies on the same filesystem without claiming any neighbouring names.
stage=$(mktemp -d "$prefix/lib/.cutboard.XXXXXXXX")
cleanup() {
    if [ -d "$stage/old" ] && [ ! -e "$app" ]; then
        mv "$stage/old" "$app" || return 1
    fi
    rm -rf "$stage"
}
trap cleanup EXIT
mkdir "$stage/new"
for part in cutboard libaccesskit.so assets licenses uninstall.sh; do
    cp -R "$here/$part" "$stage/new/"
done
escaped=$(printf '%s' "$prefix" | sed 's/[\\&|]/\\&/g')
(cd "$here/share" && find . -type f) | sed "s|^\.|$escaped/share|" > "$stage/new/installed-files"
[ ! -e "$app" ] || mv "$app" "$stage/old"
mv "$stage/new" "$app"

ln -sfn "$app/cutboard" "$prefix/bin/cutboard"
cp -R "$here/share/." "$prefix/share/"
# Menus do not search ~/.local/bin on every system.
sed "s|^Exec=cutboard|Exec=\"$escaped/bin/cutboard\"|" "$here/share/applications/dev.akshar.Cutboard.desktop" \
    > "$prefix/share/applications/dev.akshar.Cutboard.desktop"
"$app/uninstall.sh" --refresh
echo "Installed Cutboard. Start it from the menu, or run $prefix/bin/cutboard"
