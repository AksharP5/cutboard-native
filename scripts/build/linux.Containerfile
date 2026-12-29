# Links the Linux release against glibc 2.36, so it runs on systems older than the one that builds it.
FROM docker.io/library/rust:1.99.1-slim-bookworm@sha256:f2c004e3d2d8b547e8cf7ffbc29205385f4e71d23e53e4e383065db5e9f822cd
ARG ARCH
ARG RUST_TARGET
RUN if [ "$ARCH" != "$(dpkg --print-architecture)" ]; then rustup target add "$RUST_TARGET"; fi
RUN dpkg --add-architecture $ARCH && apt-get update && apt-get install -y --no-install-recommends \
        cmake ninja-build patch pkg-config libwayland-bin \
        $(if [ "$ARCH" = "$(dpkg --print-architecture)" ]; then echo gcc g++; \
          elif [ "$ARCH" = arm64 ]; then echo gcc-aarch64-linux-gnu g++-aarch64-linux-gnu; \
          else echo gcc-x86-64-linux-gnu g++-x86-64-linux-gnu; fi) \
        libc6-dev:$ARCH libx11-dev:$ARCH libxext-dev:$ARCH libxrandr-dev:$ARCH libxcursor-dev:$ARCH libxfixes-dev:$ARCH \
        libxi-dev:$ARCH libxss-dev:$ARCH libxtst-dev:$ARCH libwayland-dev:$ARCH libxkbcommon-dev:$ARCH libdecor-0-dev:$ARCH \
        libegl-dev:$ARCH libgl-dev:$ARCH libgles-dev:$ARCH libdbus-1-dev:$ARCH libudev-dev:$ARCH \
    && rm -rf /var/lib/apt/lists/*
