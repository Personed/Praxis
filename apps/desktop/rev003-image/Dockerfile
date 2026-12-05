# syntax=docker/dockerfile:1
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
FROM ${NODE_IMAGE}

ARG DEBIAN_SNAPSHOT=20261201T000000Z
RUN set -eux; \
    rm -f /etc/apt/sources.list.d/debian.sources; \
    printf '%s\n' "deb https://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT}/ bookworm main" > /etc/apt/sources.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      bash \
      ca-certificates \
      chromium \
      coreutils \
      dbus-x11 \
      ffmpeg \
      fonts-noto-cjk \
      fonts-noto-color-emoji \
      openbox \
      x11-utils \
      xvfb; \
    rm -rf /var/lib/apt/lists/*

WORKDIR /opt/rev003
COPY apps/desktop/rev003-image/package.json apps/desktop/rev003-image/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && chmod 0755 /opt/rev003/node_modules/agent-browser/bin/agent-browser-linux-* \
    && npm cache clean --force
COPY apps/desktop/scripts/rev003-runner.mjs apps/desktop/scripts/validate-rev003-evidence.mjs /opt/rev003/
COPY apps/desktop/rev003-image/entrypoint.mjs /opt/rev003/entrypoint.mjs
RUN mkdir -p /evidence && chown -R node:node /evidence /home/node

ENV HOME=/home/node \
    DISPLAY=:99 \
    XDG_RUNTIME_DIR=/tmp/rev003-runtime \
    DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/rev003-desktop-bus \
    AGENT_BROWSER_EXECUTABLE_PATH=/usr/bin/chromium \
    AGENT_BROWSER_HEADED=1 \
    AGENT_BROWSER_ARGS=--no-sandbox,--disable-dev-shm-usage

USER 1000:1000
WORKDIR /home/node
ENTRYPOINT ["node", "/opt/rev003/entrypoint.mjs"]
CMD ["sleep", "infinity"]
