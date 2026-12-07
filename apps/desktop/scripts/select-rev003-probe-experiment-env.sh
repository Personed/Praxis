#!/usr/bin/env bash
# Validates and normalizes the controlled WebKit/xvfb experiment input for the
# REV-003 hidden-view probe. Input: raw experiment string as $1. Output on
# stdout: the single-space-joined assignments that were validated and will be
# applied (empty string for baseline). Exit 1 with the reason on stderr for
# any input that cannot be applied exactly as given — unsupported whitespace,
# malformed spacing, or variables outside the strict allowlist. The probe
# launcher treats any failure as infrastructure_inconclusive before launch.
set -euo pipefail

input="${1:-}"
[[ -z "$input" ]] && exit 0

if [[ "$input" == *$'\n'* || "$input" == *$'\t'* || "$input" == *$'\r'* ]]; then
  echo "experiment input contains unsupported whitespace (only single spaces are accepted)" >&2
  exit 1
fi
if [[ "$input" == *"  "* || "$input" == " "* || "$input" == *" " ]]; then
  echo "experiment input has leading, trailing or repeated spaces" >&2
  exit 1
fi

assignments=()
IFS=' ' read -r -a assignments <<< "$input"
validated=()
for assignment in "${assignments[@]}"; do
  case "$assignment" in
    LIBGL_ALWAYS_SOFTWARE=*|WEBKIT_DISABLE_DMABUF_RENDERER=*|WEBKIT_DISABLE_COMPOSITING_MODE=*|GDK_BACKEND=*|WEBKIT_FORCE_SANDBOX=*)
      validated+=("$assignment")
      ;;
    *)
      echo "experiment variable outside the controlled allowlist: $assignment" >&2
      exit 1
      ;;
  esac
done

printf '%s' "${validated[*]}"
