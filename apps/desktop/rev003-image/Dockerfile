# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f

# snapshot.debian.org uses HTTP before ca-certificates exists; apt authenticates signed InRelease metadata.
RUN set -eux; \
    rm -f /etc/apt/sources.list.d/debian.sources; \
    { \
      printf '%s\n' "deb http://snapshot.debian.org/archive/debian/20261201T205452Z/ bookworm main"; \
      printf '%s\n' "deb http://snapshot.debian.org/archive/debian/20261201T205452Z/ bookworm-updates main"; \
      printf '%s\n' "deb http://snapshot.debian.org/archive/debian-security/20261201T194039Z/ bookworm-security main"; \
    } > /etc/apt/sources.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      bash=5.2.15-2+b13 \
      ca-certificates=20230311+deb12u1 \
      chromium=156.0.8078.114-1~deb12u1 \
      chromium-common=156.0.8078.114-1~deb12u1 \
      coreutils=9.1-1 \
      dbus-x11=1.14.10-1~deb12u1 \
      ffmpeg=7:5.1.9-0+deb12u1 \
      openbox=3.6.1-10 \
      x11-utils=7.7+5 \
      xvfb=2:21.1.7-3+deb12u13; \
    rm -rf /var/lib/apt/lists/*

WORKDIR /opt/persona
COPY apps/desktop/rev003-image/package.json apps/desktop/rev003-image/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && chmod 0755 /opt/persona/node_modules/agent-browser/bin/agent-browser-linux-* \
    && npm cache clean --force
COPY apps/desktop/scripts/rev003-runner.mjs apps/desktop/scripts/validate-rev003-evidence.mjs /opt/persona/
COPY apps/desktop/rev003-image/entrypoint.mjs /opt/persona/entrypoint.mjs
RUN mkdir -p /evidence && chown -R node:node /evidence /home/node

ENV HOME=/tmp/rev003-home \
    DISPLAY=:99 \
    XDG_RUNTIME_DIR=/tmp/rev003-runtime \
    DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/rev003-desktop-bus \
    AGENT_BROWSER_EXECUTABLE_PATH=/usr/bin/chromium \
    AGENT_BROWSER_HEADED=1 \
    AGENT_BROWSER_ARGS=--no-sandbox,--disable-dev-shm-usage

USER 1000:1000
WORKDIR /home/node
ENTRYPOINT ["node", "/opt/persona/entrypoint.mjs"]
CMD ["sleep", "infinity"]
