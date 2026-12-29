# Links the Linux release against glibc 2.36, so it runs on systems older than the one that builds it.
FROM docker.io/library/debian:bookworm-20261218-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c
ARG ARCH
RUN dpkg --add-architecture $ARCH && apt-get update && apt-get install -y --no-install-recommends \
        cmake ninja-build patch pkg-config libwayland-bin \
        $(if [ "$ARCH" = "$(dpkg --print-architecture)" ]; then echo gcc g++; \
          elif [ "$ARCH" = arm64 ]; then echo gcc-aarch64-linux-gnu g++-aarch64-linux-gnu; \
          else echo gcc-x86-64-linux-gnu g++-x86-64-linux-gnu; fi) \
        libc6-dev:$ARCH libx11-dev:$ARCH libxext-dev:$ARCH libxrandr-dev:$ARCH libxcursor-dev:$ARCH libxfixes-dev:$ARCH \
        libxi-dev:$ARCH libxss-dev:$ARCH libxtst-dev:$ARCH libwayland-dev:$ARCH libxkbcommon-dev:$ARCH libdecor-0-dev:$ARCH \
        libegl-dev:$ARCH libgl-dev:$ARCH libgles-dev:$ARCH libdbus-1-dev:$ARCH libudev-dev:$ARCH \
    && rm -rf /var/lib/apt/lists/*
