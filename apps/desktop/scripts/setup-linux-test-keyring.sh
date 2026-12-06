#!/usr/bin/env bash
# CI FIXTURE ONLY — runs a command inside a throwaway secret-service session on
# headless Linux runners. The fixed test-only password below is not a product
# secret and never ships in the application; it only unlocks a keyring created
# in a disposable HOME on the disposable runner. It never configures user
# systems and is not a runtime fallback: when no real secret service is
# available the application fails closed by design.
#
# Usage: setup-linux-test-keyring.sh <command> [args...]
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "usage: setup-linux-test-keyring.sh <command> [args...]" >&2
  exit 2
fi

for command in dbus-run-session dbus-send gnome-keyring-daemon xvfb-run; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "required command missing for Linux keyring fixture: $command" >&2
    exit 2
  fi
done

# The daemon must serve org.freedesktop.secrets on the SAME session bus the
# probe application will use, so everything runs inside one dbus-run-session.
# gnome-keyring emits shell assignments when it starts; discarding them leaves
# the bus without a usable Secret Service on current Ubuntu runners. Give the
# daemon itself a disposable HOME, evaluate its emitted environment, and require
# a real Peer.Ping before the product boot is allowed to count as evidence.
exec dbus-run-session -- bash -c '
  set -euo pipefail
  keyring_home="$(mktemp -d)"
  chmod 700 "$keyring_home"
  trap '\''rm -rf "$keyring_home"'\'' EXIT
  keyring_environment="$(
    printf %s packaged-security-ci-fixture |
      HOME="$keyring_home" \
      XDG_DATA_HOME="$keyring_home/.local/share" \
      gnome-keyring-daemon --unlock --components=secrets
  )"
  eval "$keyring_environment"

  ready=0
  for _ in $(seq 1 75); do
    if dbus-send --session --print-reply \
      --dest=org.freedesktop.DBus \
      / \
      org.freedesktop.DBus.NameHasOwner \
      string:org.freedesktop.secrets 2>/dev/null | grep -q "boolean true"; then
      if dbus-send --session --print-reply \
        --dest=org.freedesktop.secrets \
        /org/freedesktop/secrets \
        org.freedesktop.DBus.Peer.Ping >/dev/null 2>&1; then
        ready=1
        break
      fi
    fi
    sleep 0.2
  done
  if [ "$ready" -ne 1 ]; then
    echo "gnome-keyring secret service did not become ready on the fixture bus" >&2
    exit 3
  fi

  "$0" "$@"
' "$@"
