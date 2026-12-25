# Links the Linux release against glibc 2.36, so it runs on systems older than the one that builds it.
FROM docker.io/library/debian@sha256:89752e4ca018819124905ecbc6990f385c0e2aab3b7cf7ccb104d7ad3fc5ab5b
ARG ARCH
RUN dpkg --add-architecture $ARCH && apt-get update && apt-get install -y --no-install-recommends \
        cmake ninja-build patch pkg-config libwayland-bin \
        $(if [ "$ARCH" = arm64 ]; then echo gcc-aarch64-linux-gnu g++-aarch64-linux-gnu; else echo gcc g++; fi) \
        libc6-dev:$ARCH libx11-dev:$ARCH libxext-dev:$ARCH libxrandr-dev:$ARCH libxcursor-dev:$ARCH libxfixes-dev:$ARCH \
        libxi-dev:$ARCH libxss-dev:$ARCH libxtst-dev:$ARCH libwayland-dev:$ARCH libxkbcommon-dev:$ARCH libdecor-0-dev:$ARCH \
        libegl-dev:$ARCH libgl-dev:$ARCH libgles-dev:$ARCH libdbus-1-dev:$ARCH libudev-dev:$ARCH \
    && rm -rf /var/lib/apt/lists/*
