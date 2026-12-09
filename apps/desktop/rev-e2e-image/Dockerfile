# REV end-to-end Tier M evidence image — derivative of the pinned REV-003
# evidence image adding pinned git, required because the productive review
# snapshot materialization invokes the real git binary (dirty/untracked
# capture). The base digest and the derived digest are both recorded in the
# proof report; this deviation from the REV-003 pinned image is declared in
# docs/super-reviewer/rev017-evaluation-assessment.md.
FROM ghcr.io/personed/praxis-rev003-evidence@sha256:9f6699f1859c64b6b0bd1d0ea8dc2529e8e4afde169f872d31d766eb44019773

USER 0:0
RUN set -eux; \
    rm -f /etc/apt/sources.list.d/debian.sources; \
    { \
      printf '%s\n' "deb http://snapshot.debian.org/archive/debian/20261201T205452Z/ bookworm main"; \
      printf '%s\n' "deb http://snapshot.debian.org/archive/debian/20261201T205452Z/ bookworm-updates main"; \
      printf '%s\n' "deb http://snapshot.debian.org/archive/debian-security/20261201T194039Z/ bookworm-security main"; \
    } > /etc/apt/sources.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      git=1:2.39.5-0+deb12u3 \
      git-man=1:2.39.5-0+deb12u3; \
    rm -rf /var/lib/apt/lists/*; \
    git --version

USER 1000:1000
WORKDIR /home/node
