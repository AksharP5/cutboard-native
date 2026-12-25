# Shared by the release scripts. Works in the bash 3.2 that macOS ships.
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$ROOT"
. packaging/release.env
export PATH="$HOME/.blood/bin:$PATH"

# The program to build. The platform demo stands in until the app exists.
if [ -z "${ENTRY:-}" ]; then
    if [ -d app/cutboard ]; then ENTRY=cutboard.main; else ENTRY=platform.demo.main; fi
fi
JOBS=${JOBS:-$(getconf _NPROCESSORS_ONLN)}

say() { printf '\n== %s\n' "$*"; }

# fetch FILE SHA256 [URL]: downloads a pinned file, from the SDL release unless URL says otherwise, into build/cache and checks it.
fetch() {
    mkdir -p build/cache
    [ -f "build/cache/$1" ] || {
        curl -fL --retry 3 -o "build/cache/$1.part" "${3:-$SDL_URL}/$1"
        mv "build/cache/$1.part" "build/cache/$1"
    }
    local sum
    if command -v sha256sum >/dev/null; then sum=$(sha256sum "build/cache/$1"); else sum=$(shasum -a 256 "build/cache/$1"); fi
    [ "${sum%% *}" = "$2" ] || { echo "build/cache/$1 has the wrong SHA-256: ${sum%% *}" >&2; exit 1; }
}

# compile TARGET DIR: Blood writes LLVM IR for TARGET, clang turns it into DIR/objects/*.o. Linking is up to the caller.
compile() {
    say "compile $ENTRY for $1"
    rm -rf "$2/ir" "$2/objects"
    mkdir -p "$2/objects"
    blood build "$ENTRY" --release --target "$1" --emit ir -o "$2/ir"
    local flags cc
    flags=$(sed -n 's/^cflags: //p' "$2/ir/MANIFEST.txt")
    cc=${CC:-$(sed -n 's/^cc-path: //p' "$2/ir/MANIFEST.txt")}
    command -v "$cc" >/dev/null || cc=clang
    (cd "$2/ir" && ls [0-9]*.ll) | IR="$2/ir" OUT="$2/objects" CLANG="$cc" FLAGS="$flags" \
        xargs -P "$JOBS" -I {} sh -c '"$CLANG" -c $FLAGS "$IR/$1" -o "$OUT/$1.o"' _ {}
}

# assets DIR: the files the program reads at run time, and the licences.
assets() {
    local file
    for file in $ASSETS; do
        [ -f "assets/$file" ] || { echo "note: assets/$file does not exist yet" >&2; continue; }
        mkdir -p "$1/assets/$(dirname "$file")"
        cp "assets/$file" "$1/assets/$file"
    done
    mkdir -p "$1/licenses"
    cp LICENSE LICENSE-APACHE THIRD_PARTY_NOTICES.md "$1/licenses/"
    cp packaging/SDL-LICENSE.txt packaging/BLOOD-LICENSE.txt "$1/licenses/"
    for file in app/*/LICENSES.txt; do
        [ ! -f "$file" ] || cp "$file" "$1/licenses/$(basename "$(dirname "$file")").txt"
    done
}
