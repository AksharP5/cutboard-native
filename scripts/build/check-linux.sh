#!/bin/bash
# Exercise the archive outside the checkout so missing resources cannot come from the source tree.
set -euo pipefail
. "$(dirname "$0")/common.sh"
package="cutboard-$VERSION-linux-$(uname -m)"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export HOME="$work" CUTBOARD_HOME="$work/state"
cd "$work"
tar -xzf "$ROOT/dist/$package.tar.gz"
"./$package/install.sh"
app="$HOME/.local/bin/cutboard"
test "$("$app" --version)" = "cutboard $VERSION"
"$app" --file plan.excalidraw create '{"elements":[{"type":"rectangle","width":200,"height":100,"label":{"text":"Cutboard"}}]}'
"$app" --file plan.excalidraw export '{"format":"png","path":"plan.png"}'
test -s plan.png
sha256sum plan.excalidraw > saved.sha256
"$HOME/.local/lib/cutboard/uninstall.sh"
sha256sum -c saved.sha256
test ! -e "$app"
