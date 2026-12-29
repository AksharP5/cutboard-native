#!/bin/bash
# linux.sh [x86_64|aarch64]: builds dist/cutboard-VERSION-linux-ARCH.tar.gz, with SDL linked in.
# Needs Blood, clang, unzip and podman or docker. Either machine can build both.
. "$(dirname "$0")/common.sh"

ARCH=${1:-$(uname -m)}
case $ARCH in
    x86_64) TARGET=linux-x64 DEB=amd64 TRIPLE=x86_64-linux-gnu ;;
    aarch64) TARGET=linux-arm64 DEB=arm64 TRIPLE=aarch64-linux-gnu ;;
    *) echo "usage: linux.sh [x86_64|aarch64]" >&2; exit 2 ;;
esac
CONTAINER=${CONTAINER:-$(command -v podman || command -v docker)}
WORK=build/linux-$ARCH
NAME=cutboard-$VERSION-linux-$ARCH

fetch "$SDL_SOURCE" "$SDL_SOURCE_SHA256"
fetch "$ACCESSKIT.zip" "$ACCESSKIT_SHA256" "$ACCESSKIT_URL"
compile "$TARGET" "$WORK"

say "container for $ARCH"
"$CONTAINER" build -q -t "cutboard-link-$ARCH" --build-arg ARCH=$DEB --build-arg RUST_TARGET=$ARCH-unknown-linux-gnu -f scripts/build/linux.Containerfile scripts/build

say "SDL $SDL_VERSION, AccessKit $ACCESSKIT_VERSION and link"
unzip -qo "build/cache/$ACCESSKIT.zip" "$ACCESSKIT/Cargo.*" "$ACCESSKIT/src/*" -d "$WORK"
cp packaging/linux/sdl-file-drop.patch build/
"$CONTAINER" run --rm -v "$ROOT/build:/build" -w "/$WORK" \
    -e ACCESSKIT="$ACCESSKIT" -e T=$TRIPLE -e JOBS="$JOBS" -e SDL="SDL3-$SDL_VERSION" -e SOURCE="/build/cache/$SDL_SOURCE" \
    -e PKG_CONFIG_LIBDIR=/usr/lib/$TRIPLE/pkgconfig:/usr/share/pkgconfig "cutboard-link-$ARCH" bash -euc '
    if [ ! -f "$SDL/out/libSDL3.a" ]; then
        rm -rf "$SDL" && tar -xzf "$SOURCE"
        patch -d "$SDL" -p1 < /build/sdl-file-drop.patch
        cmake -S "$SDL" -B "$SDL/out" -G Ninja -DCMAKE_BUILD_TYPE=Release \
            -DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSTEM_PROCESSOR=${T%%-*} \
            -DCMAKE_C_COMPILER=$T-gcc -DCMAKE_CXX_COMPILER=$T-g++ -DCMAKE_C_FLAGS="-ffunction-sections -fdata-sections" \
            -DSDL_SHARED=OFF -DSDL_STATIC=ON -DSDL_TEST_LIBRARY=OFF -DSDL_DEPS_SHARED=ON \
            -DSDL_AUDIO=OFF -DSDL_JOYSTICK=OFF -DSDL_HAPTIC=OFF -DSDL_HIDAPI=OFF -DSDL_SENSOR=OFF -DSDL_CAMERA=OFF -DSDL_GPU=OFF -DSDL_TRAY=OFF -DSDL_KMSDRM=OFF \
            -DSDL_X11=ON -DSDL_WAYLAND=ON -DSDL_DBUS=ON -DSDL_IBUS=OFF > "$SDL/configure.log"
        cmake --build "$SDL/out" -j "$JOBS" > "$SDL/build.log"
    fi
    target=${T%%-*}-unknown-linux-gnu
    linker=CARGO_TARGET_${target^^}
    env "${linker//-/_}_LINKER=$T-gcc" CARGO_PROFILE_RELEASE_STRIP=symbols \
        cargo build --locked --release --lib --manifest-path "$ACCESSKIT/Cargo.toml" --target "$target" --jobs "$JOBS"
    cp "$ACCESSKIT/target/$target/release/libaccesskit.so" .
    $T-gcc -o cutboard objects/*.o "$SDL/out/libSDL3.a" -lm -ldl -lpthread \
        -Wl,--gc-sections,-z,relro,-z,now,-s
'

newest=$(objdump -T "$WORK/cutboard" "$WORK/libaccesskit.so" | grep -o 'GLIBC_[0-9.]*' | sort -Vu | tail -1)
echo "needs $newest"
[ "$(printf '%s\n' "$newest" GLIBC_2.36 | sort -V | tail -1)" = GLIBC_2.36 ]

say "package $NAME"
rm -rf "$WORK/$NAME"
mkdir -p "$WORK/$NAME/share" dist
cp "$WORK/cutboard" "$WORK/libaccesskit.so" packaging/linux/install.sh packaging/linux/uninstall.sh "$WORK/$NAME/"
assets "$WORK/$NAME"
install -Dm644 packaging/linux/cutboard.desktop "$WORK/$NAME/share/applications/$APP_ID.desktop"
install -Dm644 packaging/linux/mime.xml "$WORK/$NAME/share/mime/packages/$APP_ID.xml"
install -Dm644 packaging/icon.svg "$WORK/$NAME/share/icons/hicolor/scalable/apps/$APP_ID.svg"
install -Dm644 packaging/icon.png "$WORK/$NAME/share/icons/hicolor/256x256/apps/$APP_ID.png"
tar -C "$WORK" --owner=0 --group=0 --sort=name -czf "dist/$NAME.tar.gz" "$NAME"
ls -l "dist/$NAME.tar.gz"
