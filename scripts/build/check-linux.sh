#!/bin/bash
# Exercise the archive outside the checkout so missing resources cannot come from the source tree.
set -euo pipefail
. "$(dirname "$0")/common.sh"
package="cutboard-$VERSION-linux-$(uname -m)"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export HOME="$work/Art & design" CUTBOARD_HOME="$work/state"
cd "$work"
tar -xzf "$ROOT/dist/$package.tar.gz"
mkdir -p "$HOME/.local/lib/cutboard.old" "$HOME/.local/lib/cutboard.new"
touch "$HOME/.local/lib/cutboard.old/keep" "$HOME/.local/lib/cutboard.new/keep"
"./$package/install.sh"
app="$HOME/.local/bin/cutboard"
test "$("$app" --version)" = "cutboard $VERSION"
"$app" --file plan.excalidraw create '{"elements":[{"type":"rectangle","width":200,"height":100,"label":{"text":"Cutboard"}}]}'
sha256sum plan.excalidraw > saved.sha256
"./$package/install.sh"
desktop="$HOME/.local/share/applications/$APP_ID.desktop"
grep -Fxq "Exec=\"$app\" %u" "$desktop"
"$app" --file plan.excalidraw export '{"format":"png","path":"plan.png"}'
test -s plan.png
/usr/bin/python3 "$ROOT/scripts/e2e/atspi.py" "$app"
"$HOME/.local/lib/cutboard/uninstall.sh"
sha256sum -c saved.sha256
test ! -e "$app"
test ! -e "$desktop"
test -f "$HOME/.local/lib/cutboard.old/keep"
test -f "$HOME/.local/lib/cutboard.new/keep"
