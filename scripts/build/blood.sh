#!/bin/bash
# blood.sh: installs the pinned Blood toolchain under ~/.blood and fetches the packages in package.lock,
# for machines that have neither, such as CI.
. "$(dirname "$0")/common.sh"

case $(uname -s)-$(uname -m) in
    Linux-x86_64) SYSTEM=linux-x86_64 ;;
    Linux-aarch64) SYSTEM=linux-arm64 ;;
    Darwin-arm64) SYSTEM=macos-arm64 ;;
    *) echo "no Blood toolchain for $(uname -sm)" >&2; exit 2 ;;
esac
grep -q "toolchain: \"$BLOOD_VERSION\"" workspace.blood || { echo "workspace.blood and packaging/release.env pin different Blood versions" >&2; exit 1; }
HOME_DIR=$HOME/.blood
FOLDER=$HOME_DIR/toolchains/v$BLOOD_VERSION
SUM=BLOOD_SHA256_${SYSTEM//-/_}

if [ ! -x "$FOLDER/blood" ]; then
    fetch "blood-$BLOOD_VERSION-$SYSTEM.tar.gz" "${!SUM}" "https://github.com/anomalyco/blood/releases/download/v$BLOOD_VERSION"
    mkdir -p "$FOLDER"
    tar -xzf "build/cache/blood-$BLOOD_VERSION-$SYSTEM.tar.gz" -C "$FOLDER"
fi
[ -e "$HOME_DIR/default" ] || ln -s "toolchains/v$BLOOD_VERSION" "$HOME_DIR/default"
mkdir -p "$HOME_DIR/bin"
[ -e "$HOME_DIR/bin/blood" ] || ln -s ../default/blood "$HOME_DIR/bin/blood"
"$HOME_DIR/bin/blood" --version
"$HOME_DIR/bin/blood" pkg fetch
