#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "Linux .deb installation probe is Linux-only" >&2
  exit 2
fi

package=$(find target -path '*/bundle/deb/*.deb' -type f | sort | head -n 1)
if [[ -z "$package" ]]; then
  echo "no Linux .deb package found under target/*/bundle/deb" >&2
  exit 2
fi
package=$(realpath "$package")
package_name=$(dpkg-deb -f "$package" Package)
package_version=$(dpkg-deb -f "$package" Version)
package_arch=$(dpkg-deb -f "$package" Architecture)
if [[ -z "$package_name" || -z "$package_version" || -z "$package_arch" ]]; then
  echo "package control metadata is incomplete" >&2
  exit 2
fi

if dpkg-query -W "$package_name" >/dev/null 2>&1; then
  echo "package $package_name is already installed; the probe requires a clean runner" >&2
  exit 2
fi

work=$(mktemp -d /tmp/modus-deb-install-probe.XXXXXX)
cleanup() {
  if dpkg-query -W "$package_name" >/dev/null 2>&1; then
    sudo env DEBIAN_FRONTEND=noninteractive apt-get purge -y "$package_name" >/dev/null 2>&1 || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT

apt_install() {
  local deb="$1"
  sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y "$deb"
}

apt_purge() {
  sudo env DEBIAN_FRONTEND=noninteractive apt-get purge -y "$package_name"
}

installed_version() {
  dpkg-query -W -f='${Version}' "$package_name" 2>/dev/null || true
}

assert_installed_version() {
  local expected="$1"
  local actual
  actual=$(installed_version)
  if [[ "$actual" != "$expected" ]]; then
    echo "installed package version mismatch: expected $expected, got ${actual:-missing}" >&2
    return 1
  fi
}

package_binaries() {
  dpkg-query -L "$package_name" 2>/dev/null |
    awk '$0 ~ /^\/usr\/bin\/[^\/]+$/ { print }' |
    while IFS= read -r path; do
      if [[ -f "$path" && -x "$path" ]]; then
        printf '%s\n' "$path"
      fi
    done
}

resource_roots() {
  dpkg-query -L "$package_name" 2>/dev/null |
    awk '$0 ~ /^\/.+\/bin\/modus-plugin-execution-supervisor$/ {
      sub(/\/bin\/modus-plugin-execution-supervisor$/, "", $0)
      print
    }'
}

binary_path=""
resource_root=""
old_installed_binary=""

# Mediation is factual: the kernel mediates unprivileged user namespaces only
# when the sysctl exists AND its value is 1. On Ubuntu 22.04 the sysctl exists
# with value 0 and nothing is enforced; the profile is intentionally not
# loaded there, so existence must not gate the assertions.
apparmor_supported() {
  [[ -e /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]] &&     [[ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" == "1" ]]
}

assert_apparmor_state() {
  local expected="$1"
  if ! apparmor_supported; then
    return 0
  fi
  local status
  status=$(sudo aa-status 2>/dev/null || true)
  if [[ "$expected" == loaded ]]; then
    if ! grep -Eq '(^|[[:space:]])modus([[:space:]]|$)' <<<"$status"; then
      echo "AppArmor profile modus is not loaded after installation" >&2
      return 1
    fi
  elif grep -Eq '(^|[[:space:]])modus([[:space:]]|$)' <<<"$status"; then
    echo "AppArmor profile modus survived package purge" >&2
    return 1
  fi
}

assert_installed_layout() {
  local expected_binary="$1"
  local binaries=()
  local roots=()
  mapfile -t binaries < <(package_binaries)
  mapfile -t roots < <(resource_roots)
  if [[ "${#binaries[@]}" != 1 ]]; then
    echo "expected exactly one package-owned executable under /usr/bin, got: ${binaries[*]:-none}" >&2
    return 1
  fi
  if [[ "${#roots[@]}" != 1 ]]; then
    echo "expected exactly one packaged plugin resource root, got: ${roots[*]:-none}" >&2
    return 1
  fi
  binary_path="${binaries[0]}"
  resource_root="${roots[0]}"
  if [[ "$binary_path" != "/usr/bin/$expected_binary" ]]; then
    echo "expected installed executable /usr/bin/$expected_binary, got $binary_path" >&2
    return 1
  fi
  if [[ ! -f /etc/apparmor.d/modus ]]; then
    echo "installed package is missing /etc/apparmor.d/modus" >&2
    return 1
  fi
  if ! grep -Fq 'profile modus /usr/bin/modus' /etc/apparmor.d/modus; then
    echo "AppArmor profile does not attach to /usr/bin/modus" >&2
    return 1
  fi
  assert_apparmor_state loaded

  local required
  for required in \
    bin/modus-plugin-execution-supervisor \
    bin/modus-plugin-worker \
    bin/modus-plugin-sandbox-probe; do
    if [[ ! -x "$resource_root/$required" ]]; then
      echo "installed resource is missing executable $resource_root/$required" >&2
      return 1
    fi
  done
  for required in sidecar renderer; do
    if [[ ! -d "$resource_root/$required" ]]; then
      echo "installed resource is missing directory $resource_root/$required" >&2
      return 1
    fi
  done

  local desktops=()
  mapfile -t desktops < <(
    dpkg-query -L "$package_name" 2>/dev/null |
      awk '$0 ~ /^\/usr\/share\/applications\/[^\/]+\.desktop$/ { print }'
  )
  if [[ "${#desktops[@]}" != 1 ]]; then
    echo "expected exactly one installed desktop entry, got: ${desktops[*]:-none}" >&2
    return 1
  fi
  DESKTOP_FILE="${desktops[0]}" EXPECTED_BINARY="$expected_binary" python3 - <<'PY'
import os, shlex
path = os.environ["DESKTOP_FILE"]
expected = os.environ["EXPECTED_BINARY"]
other = "modus" if expected == "app" else "app"
lines = open(path, encoding="utf-8").read().splitlines()
exec_lines = [line[len("Exec="):] for line in lines if line.startswith("Exec=")]
if len(exec_lines) != 1:
    raise SystemExit(f"{path}: expected exactly one Exec line, got {len(exec_lines)}")
try:
    tokens = shlex.split(exec_lines[0])
except ValueError as error:
    raise SystemExit(f"{path}: Exec line is not shell-parseable: {error}")
if any(token in {other, f"/usr/bin/{other}"} or token.endswith(f"/{other}") for token in tokens):
    raise SystemExit(f"{path}: Exec references the wrong {other} binary: {tokens!r}")
if not any(token in {expected, f"/usr/bin/{expected}"} or token.endswith(f"/{expected}") for token in tokens):
    raise SystemExit(f"{path}: Exec does not invoke the {expected} binary: {tokens!r}")
PY

  ldd "$binary_path" >"$work/ldd.log" 2>&1 || true
  if grep -q 'not found' "$work/ldd.log"; then
    echo "installed executable has unresolved shared libraries" >&2
    cat "$work/ldd.log" >&2
    return 1
  fi

  : >"$work/dpkg-verify.log"
  dpkg -V "$package_name" >"$work/dpkg-verify.log" 2>&1 || true
  if [[ -s "$work/dpkg-verify.log" ]]; then
    echo "dpkg verification reported installed-file drift" >&2
    cat "$work/dpkg-verify.log" >&2
    return 1
  fi
}

assert_purge_clean() {
  local label="$1"
  if dpkg-query -W "$package_name" >/dev/null 2>&1; then
    echo "$label purge left package $package_name installed" >&2
    return 1
  fi
  if [[ -n "$binary_path" && -e "$binary_path" ]]; then
    echo "$label purge left installed executable $binary_path" >&2
    return 1
  fi
  if [[ -n "$resource_root" && -e "$resource_root" ]]; then
    echo "$label purge left installed resource root $resource_root" >&2
    return 1
  fi
  if [[ -e /etc/apparmor.d/modus ]]; then
    echo "$label purge left /etc/apparmor.d/modus" >&2
    return 1
  fi
  assert_apparmor_state unloaded
}

old_version="0~modus-install-probe"
old_package="$work/modus-install-probe-old.deb"
old_root="$work/old-root"
old_control="$work/old-control"
mkdir -p "$old_root" "$old_control"
dpkg-deb -x "$package" "$old_root"
dpkg-deb -e "$package" "$old_control"
mkdir -p "$old_root/DEBIAN"
cp -a "$old_control"/. "$old_root/DEBIAN/"
sed -i "s/^Version:.*/Version: $old_version/" "$old_root/DEBIAN/control"
old_supervisor=$(find "$old_root" -path '*/bin/modus-plugin-execution-supervisor' -type f | sort | head -n 1)
if [[ -z "$old_supervisor" ]]; then
  echo "extracted package has no plugin supervisor for the synthetic upgrade fixture" >&2
  exit 2
fi
old_resource_root=$(dirname "$(dirname "$old_supervisor")")
upgrade_sentinel="$old_resource_root/probe-stale-upgrade-file"
installed_upgrade_sentinel="${upgrade_sentinel#"$old_root"}"
bin_upgrade_sentinel="$old_root/usr/bin/probe-stale-upgrade-binary"
installed_bin_upgrade_sentinel="${bin_upgrade_sentinel#"$old_root"}"
if [[ ! -x "$old_root/usr/bin/modus" ]]; then
  echo "extracted package does not contain the expected /usr/bin/modus executable" >&2
  exit 2
fi
mv "$old_root/usr/bin/modus" "$old_root/usr/bin/app"
old_desktop=$(find "$old_root/usr/share/applications" -maxdepth 1 -type f -name '*.desktop' | sort | head -n 1)
if [[ -z "$old_desktop" ]]; then
  echo "extracted package has no desktop entry for the synthetic upgrade fixture" >&2
  exit 2
fi
python3 - "$old_desktop" <<'PY'
import shlex, sys
path = sys.argv[1]
lines = open(path, encoding="utf-8").read().splitlines()
for index, line in enumerate(lines):
    if line.startswith("Exec="):
        tokens = shlex.split(line[len("Exec="):])
        tokens = [
            "/usr/bin/app" if token == "/usr/bin/modus"
            else "app" if token == "modus"
            else token[:-len("/modus")] + "/app" if token.endswith("/modus")
            else token
            for token in tokens
        ]
        lines[index] = "Exec=" + shlex.join(tokens)
        break
else:
    raise SystemExit(f"{path}: desktop entry has no Exec line")
open(path, "w", encoding="utf-8").write("\n".join(lines) + "\n")
PY
printf 'stale upgrade probe sentinel\n' >"$upgrade_sentinel"
printf 'stale upgrade probe binary sentinel\n' >"$bin_upgrade_sentinel"
(
  cd "$old_root"
  find . -type f ! -path './DEBIAN/*' -printf '%P\0' | sort -z | xargs -0 md5sum >DEBIAN/md5sums
)
dpkg-deb --root-owner-group -b "$old_root" "$old_package" >/dev/null

printf 'install-probe-package=%s\n' "$package"
printf 'install-probe-control=%s %s %s\n' "$package_name" "$package_version" "$package_arch"

apt_install "$old_package"
assert_installed_version "$old_version"
assert_installed_layout app
if [[ ! -f "$installed_upgrade_sentinel" || ! -f "$installed_bin_upgrade_sentinel" ]]; then
  echo "synthetic old-package sentinels were not installed" >&2
  exit 1
fi
old_installed_binary="$binary_path"
printf 'install-probe-old-install=pass binary=%s resource-root=%s\n' "$binary_path" "$resource_root"

apt_install "$package"
assert_installed_version "$package_version"
assert_installed_layout modus
if [[ "$binary_path" == "$old_installed_binary" ]]; then
  echo "upgrade did not replace the old binary path $old_installed_binary" >&2
  exit 1
fi
if [[ -e "$old_installed_binary" ]]; then
  echo "upgrade left the old binary path $old_installed_binary" >&2
  exit 1
fi
if [[ -e "$installed_upgrade_sentinel" || -e "$installed_bin_upgrade_sentinel" ]]; then
  echo "upgrade left a stale package-owned sentinel" >&2
  exit 1
fi
printf 'install-probe-upgrade=pass stale-sentinels-removed=yes binary=%s resource-root=%s\n' "$binary_path" "$resource_root"

apt_purge
assert_purge_clean upgrade
printf 'install-probe-upgrade-purge=pass package-files-removed=yes\n'

apt_install "$package"
assert_installed_version "$package_version"
assert_installed_layout modus
printf 'install-probe-fresh-install=pass binary=%s resource-root=%s\n' "$binary_path" "$resource_root"

apt_purge
assert_purge_clean fresh
printf 'install-probe-fresh-purge=pass package-files-removed=yes\n'
printf 'deb-installation-probe=pass install upgrade purge validated for %s %s\n' "$package_name" "$package_version"
