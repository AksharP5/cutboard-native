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

# The new files are complete before they replace the old ones, so a running copy keeps working.
rm -rf "$app.new"
mkdir "$app.new"
for part in cutboard assets licenses uninstall.sh; do
    [ ! -e "$here/$part" ] || cp -R "$here/$part" "$app.new/"
done
(cd "$here/share" && find . -type f) | sed "s|^\.|$prefix/share|" > "$app.new/installed-files"
rm -rf "$app.old"
[ ! -e "$app" ] || mv "$app" "$app.old"
mv "$app.new" "$app"
rm -rf "$app.old"

ln -sfn "$app/cutboard" "$prefix/bin/cutboard"
cp -R "$here/share/." "$prefix/share/"
# Menus do not search ~/.local/bin on every system.
sed "s|^Exec=cutboard|Exec=\"$prefix/bin/cutboard\"|" "$here/share/applications/dev.akshar.Cutboard.desktop" \
    > "$prefix/share/applications/dev.akshar.Cutboard.desktop"
"$app/uninstall.sh" --refresh
echo "Installed Cutboard. Start it from the menu, or run $prefix/bin/cutboard"
