# Lane V packaged-review verdict evidence image.
#
# The Ubuntu base image is digest-pinned. The exact .deb built by the workflow
# is installed into this derivative image, so the proof container can run as an
# unprivileged user with a read-only root filesystem. llama.cpp is compiled in
# a builder stage sharing the same base because the proof container runs the
# pinned GGUF locally with network=none.
#
# Container-scoped installation note: the package's AppArmor postinst host
# integration cannot load a host policy from inside an unprivileged image
# build. A temporary build-time apparmor_parser no-op lets dpkg complete the
# otherwise normal package installation; Kiri supplies the containment for this
# proof, and host AppArmor installation is separately covered by Lane P.

# syntax=docker/dockerfile:1
FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391 AS llama-build

USER 0:0
ARG LLAMA_TARBALL_SHA256=eafba153a0e787a8ae4e1fc3345f4dd0e498d10a74bcf050a11fed155dde2b0f
ARG LLAMA_TARBALL_URL=https://codeload.github.com/ggml-org/llama.cpp/tar.gz/626a6557dca28917d34cc430521077ebc149e453
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      build-essential \
      cmake \
      curl \
      ca-certificates; \
    rm -rf /var/lib/apt/lists/*; \
    curl -fsSL "$LLAMA_TARBALL_URL" -o /tmp/llama.tar.gz; \
    echo "$LLAMA_TARBALL_SHA256  /tmp/llama.tar.gz" | sha256sum -c -; \
    mkdir -p /opt/llama-src; \
    tar -xzf /tmp/llama.tar.gz -C /opt/llama-src --strip-components=1; \
    cmake -S /opt/llama-src -B /opt/llama-src/build \
      -DCMAKE_BUILD_TYPE=Release \
      -DBUILD_SHARED_LIBS=OFF \
      -DGGML_NATIVE=OFF \
      -DGGML_BACKEND_DL=OFF \
      -DLLAMA_BUILD_TESTS=OFF \
      -DLLAMA_BUILD_EXAMPLES=OFF \
      -DLLAMA_BUILD_SERVER=ON \
      -DLLAMA_CURL=OFF; \
    cmake --build /opt/llama-src/build --config Release --target llama-server -j "$(nproc)"; \
    mkdir -p /opt/llama/bin; \
    cp /opt/llama-src/build/bin/llama-server /opt/llama/bin/llama-server; \
    /opt/llama/bin/llama-server --version

FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391

USER 0:0
ARG MODUS_DEB_SHA256
ARG MODUS_SOURCE_SHA
ARG MODUS_IMAGE_BUILD_RUN_ID
ARG MODUS_DOCKERFILE_SHA256
RUN --mount=type=bind,source=modus.deb,target=/tmp/modus.deb,ro set -eux; \
    echo "$MODUS_DEB_SHA256" | grep -Eq '^[0-9a-f]{64}$'; \
    echo "$MODUS_SOURCE_SHA" | grep -Eq '^[0-9a-f]{40}$'; \
    test -n "$MODUS_IMAGE_BUILD_RUN_ID"; \
    echo "$MODUS_DOCKERFILE_SHA256" | grep -Eq '^[0-9a-f]{64}$'; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      apparmor \
      ca-certificates \
      dbus \
      git \
      libgomp1 \
      procps \
      xvfb \
      xauth; \
    mv /usr/sbin/apparmor_parser /usr/sbin/apparmor_parser.real; \
    printf '#!/bin/sh\nexit 0\n' > /usr/sbin/apparmor_parser; \
    chmod 0755 /usr/sbin/apparmor_parser; \
    apt-get install -y --no-install-recommends /tmp/modus.deb; \
    rm -f /usr/sbin/apparmor_parser; \
    mv /usr/sbin/apparmor_parser.real /usr/sbin/apparmor_parser; \
    rm -rf /var/lib/apt/lists/*; \
    test -x /usr/bin/modus; \
    test -x /usr/lib/Modus/bin/node; \
    git --version; \
    xvfb-run --help >/dev/null; \
    printf '%s\n' "{\"schemaVersion\":1,\"kind\":\"packaged-review-smoke-image-provenance\",\"packageSha256\":\"$MODUS_DEB_SHA256\",\"sourceSha\":\"$MODUS_SOURCE_SHA\",\"dockerfileSha256\":\"$MODUS_DOCKERFILE_SHA256\",\"imageBuildRunId\":\"$MODUS_IMAGE_BUILD_RUN_ID\",\"baseImage\":\"ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391\",\"installation\":\"exact workflow-built .deb installed at image build time\"}" > /opt/modus-provenance.json

COPY --from=llama-build /opt/llama/bin/llama-server /opt/llama/bin/llama-server
RUN chmod 0755 /opt/llama/bin/llama-server

USER 1000:1000
WORKDIR /tmp
