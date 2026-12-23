#!/bin/sh
# Removes what install.sh installed. Drawings and settings stay.
set -eu
app=$(cd "$(dirname "$0")" && pwd)
prefix=$(cd "$app/../.." && pwd)

refresh() {
    ! command -v update-desktop-database >/dev/null || update-desktop-database "$prefix/share/applications" >/dev/null 2>&1 || true
    ! command -v update-mime-database >/dev/null || update-mime-database "$prefix/share/mime" >/dev/null 2>&1 || true
    ! command -v gtk-update-icon-cache >/dev/null || gtk-update-icon-cache -qtf "$prefix/share/icons/hicolor" 2>/dev/null || true
}
if [ "${1:-}" = --refresh ]; then
    refresh
    exit 0
fi

[ -f "$app/installed-files" ] || { echo "$app was not installed by install.sh" >&2; exit 1; }
while IFS= read -r file; do rm -f "$file"; done < "$app/installed-files"
[ "$(readlink "$prefix/bin/cutboard" || true)" != "$app/cutboard" ] || rm "$prefix/bin/cutboard"
rm -rf "$app"
refresh
echo "Removed Cutboard. Your drawings were not touched."
