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

assert_installed_layout() {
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
sed -i '/  usr\/bin\/modus$/d' "$old_root/DEBIAN/md5sums"
printf 'stale upgrade probe sentinel\n' >"$upgrade_sentinel"
printf 'stale upgrade probe binary sentinel\n' >"$bin_upgrade_sentinel"
(
  cd "$old_root"
  md5sum \
    "usr/bin/app" \
    "usr/bin/probe-stale-upgrade-binary" \
    "${upgrade_sentinel#"$old_root"/}"
) >>"$old_root/DEBIAN/md5sums"
dpkg-deb --root-owner-group -b "$old_root" "$old_package" >/dev/null

printf 'install-probe-package=%s\n' "$package"
printf 'install-probe-control=%s %s %s\n' "$package_name" "$package_version" "$package_arch"

apt_install "$old_package"
assert_installed_version "$old_version"
assert_installed_layout
if [[ ! -f "$installed_upgrade_sentinel" || ! -f "$installed_bin_upgrade_sentinel" ]]; then
  echo "synthetic old-package sentinels were not installed" >&2
  exit 1
fi
old_installed_binary="$binary_path"
printf 'install-probe-old-install=pass binary=%s resource-root=%s\n' "$binary_path" "$resource_root"

apt_install "$package"
assert_installed_version "$package_version"
assert_installed_layout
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
assert_installed_layout
printf 'install-probe-fresh-install=pass binary=%s resource-root=%s\n' "$binary_path" "$resource_root"

apt_purge
assert_purge_clean fresh
printf 'install-probe-fresh-purge=pass package-files-removed=yes\n'
printf 'deb-installation-probe=pass install upgrade purge validated for %s %s\n' "$package_name" "$package_version"
