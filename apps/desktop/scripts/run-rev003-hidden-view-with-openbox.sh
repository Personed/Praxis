#!/usr/bin/env bash
set -euo pipefail

binary=${1:-}
if [[ -z "$binary" || ! -x "$binary" ]]; then
  echo "usage: run-rev003-hidden-view-with-openbox.sh EXECUTABLE" >&2
  exit 2
fi

openbox --sm-disable >"${HOME}/openbox.log" 2>&1 &
wm_pid=$!
cleanup() {
  kill "$wm_pid" >/dev/null 2>&1 || true
}
trap cleanup EXIT

ready=0
for _ in $(seq 1 100); do
  wm_check=$(xprop -root _NET_SUPPORTING_WM_CHECK 2>/dev/null || true)
  if [[ "$wm_check" == *"_NET_SUPPORTING_WM_CHECK(WINDOW)"* ]] && kill -0 "$wm_pid" >/dev/null 2>&1; then
    ready=1
    break
  fi
  if ! kill -0 "$wm_pid" >/dev/null 2>&1; then
    break
  fi
  sleep 0.1
done

if [[ "$ready" != 1 ]]; then
  echo "openbox did not establish a factual EWMH window manager" >&2
  exit 2
fi

exec "$binary"
