#!/usr/bin/env bash
# CI FIXTURE ONLY — runs a command inside a throwaway secret-service session on
# headless Linux runners. The empty-password unlock is strictly a test fixture
# of disposable CI machines; it never ships in the product, never configures
# user systems, and is not a runtime fallback: when no real secret service is
# available the application fails closed by design.
#
# Usage: setup-linux-test-keyring.sh <command> [args...]
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "usage: setup-linux-test-keyring.sh <command> [args...]" >&2
  exit 2
fi

for command in dbus-run-session gnome-keyring-daemon xvfb-run; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "required command missing for Linux keyring fixture: $command" >&2
    exit 2
  fi
done

# The daemon must serve org.freedesktop.secrets on the SAME session bus the
# probe application will use, so everything runs inside one dbus-run-session.
# Empty-password unlock is the documented headless-CI pattern (the keyring-rs
# crate CI uses the same approach); the keyring exists only in the memory of
# the disposable runner. Failure to unlock or start the daemon fails the
# fixture explicitly — never a silent skip.
exec dbus-run-session -- bash -c '
  if ! printf "" | gnome-keyring-daemon --unlock >/dev/null 2>&1; then
    echo "gnome-keyring-daemon rejected the empty-password fixture unlock" >&2
    exit 3
  fi
  exec "$0" "$@"
' "$@"
