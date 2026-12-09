# REV Tier M evidence image — derivative of the pinned REV-003 evidence image
# adding pinned git and a pinned llama.cpp build, required because:
#  - git: the productive review snapshot materialization invokes the real git
#    binary (dirty/untracked capture);
#  - llama.cpp llama-server: the Tier M lanes run a local quantized model with
#    no API keys, serving an OpenAI-compatible endpoint on loopback inside the
#    container (which then runs with --network none).
# Prebuilt upstream binaries target ubuntu-24.04 glibc 2.39 and cannot run on
# this bookworm base (glibc 2.36), so llama.cpp is compiled in a builder stage
# sharing the exact same base image. The base digest, the pinned llama.cpp
# commit/tarball sha256 and the derived image id are recorded in proof reports;
# this deviation from the REV-003 pinned image is declared in
# docs/super-reviewer/rev017-evaluation-assessment.md.
# The apt freshness check (Valid-Until) is disabled scoped to this image:
# with a timestamp-pinned snapshot, rollback is already impossible by
# construction — the client fetches exactly that signed snapshot. The check
# only adds deterministic future breakage as real time passes; integrity
# comes from the temporal pin, the signed Release files and the pinned
# package versions.

# syntax=docker/dockerfile:1
FROM ghcr.io/personed/praxis-rev003-evidence@sha256:9f6699f1859c64b6b0bd1d0ea8dc2529e8e4afde169f872d31d766eb44019773 AS llama-build

USER 0:0
# llama.cpp b13086, commit 626a6557dca28917d34cc430521077ebc149e453.
ARG LLAMA_TARBALL_SHA256=eafba153a0e787a8ae4e1fc3345f4dd0e498d10a74bcf050a11fed155dde2b0f
ARG LLAMA_TARBALL_URL=https://codeload.github.com/ggml-org/llama.cpp/tar.gz/626a6557dca28917d34cc430521077ebc149e453
RUN set -eux; \
    rm -f /etc/apt/sources.list.d/debian.sources; \
    { \
      printf '%s\n' "deb http://snapshot.debian.org/archive/debian/20261208T203211Z/ bookworm main"; \
      printf '%s\n' "deb http://snapshot.debian.org/archive/debian/20261208T203211Z/ bookworm-updates main"; \
      printf '%s\n' "deb http://snapshot.debian.org/archive/debian-security/20261209T031800Z/ bookworm-security main"; \
    } > /etc/apt/sources.list; \
    printf '%s\n' 'Acquire::Check-Valid-Until "false";' > /etc/apt/apt.conf.d/90snapshot-pin; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      build-essential=12.9 \
      cmake=3.25.1-1 \
      curl=7.88.1-10+deb12u15 \
      ca-certificates=20230311+deb12u1; \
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

FROM ghcr.io/personed/praxis-rev003-evidence@sha256:9f6699f1859c64b6b0bd1d0ea8dc2529e8e4afde169f872d31d766eb44019773

USER 0:0
RUN set -eux; \
    rm -f /etc/apt/sources.list.d/debian.sources; \
    { \
      printf '%s\n' "deb http://snapshot.debian.org/archive/debian/20261208T203211Z/ bookworm main"; \
      printf '%s\n' "deb http://snapshot.debian.org/archive/debian/20261208T203211Z/ bookworm-updates main"; \
      printf '%s\n' "deb http://snapshot.debian.org/archive/debian-security/20261209T031800Z/ bookworm-security main"; \
    } > /etc/apt/sources.list; \
    printf '%s\n' 'Acquire::Check-Valid-Until "false";' > /etc/apt/apt.conf.d/90snapshot-pin; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      git=1:2.39.5-0+deb12u3 \
      git-man=1:2.39.5-0+deb12u3 \
      libgomp1=12.2.0-14+deb12u1; \
    rm -rf /var/lib/apt/lists/*; \
    git --version

COPY --from=llama-build /opt/llama/bin/llama-server /opt/llama/bin/llama-server
RUN chmod 0755 /opt/llama/bin/llama-server

USER 1000:1000
WORKDIR /home/node
