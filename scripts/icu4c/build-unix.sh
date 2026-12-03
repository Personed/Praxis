#!/usr/bin/env bash
set -euo pipefail

icu_version=78.3
source_sha256=3a2e7a47604ba702f345878308e6fefeca612ee895cf4a5f222e7955fabfe0c0
data_sha256=9d8b3899096aeb83e4e21ef8a40fec9e03b28db18c48452efac882ce25a91e27

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
work_dir=${1:-$PWD/.icu4c-build}
prefix=${2:-$work_dir/install}
mkdir -p "$work_dir/downloads" "$prefix"
if [ -f "$prefix/.complete" ]; then
  printf '%s\n' "$prefix"
  exit 0
fi

fetch() {
  local url=$1 output=$2 expected=$3
  if [ ! -f "$output" ]; then
    curl -fL --retry 3 --output "$output" "$url"
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum "$output" | awk '{print $1}')
  else
    actual=$(shasum -a 256 "$output" | awk '{print $1}')
  fi
  if [ "$actual" != "$expected" ]; then
    echo "SHA256 mismatch for $output: expected $expected got $actual" >&2
    exit 1
  fi
}

src_tgz=$work_dir/downloads/icu4c-$icu_version-sources.tgz
data_zip=$work_dir/downloads/icu4c-$icu_version-data.zip
fetch "https://github.com/unicode-org/icu/releases/download/release-$icu_version/icu4c-$icu_version-sources.tgz" "$src_tgz" "$source_sha256"
fetch "https://github.com/unicode-org/icu/releases/download/release-$icu_version/icu4c-$icu_version-data.zip" "$data_zip" "$data_sha256"

if [ ! -d "$work_dir/icu/source" ]; then
  tar -xzf "$src_tgz" -C "$work_dir"
fi
# The source tarball contains prebuilt data in source/data/in. ICU only honors
# ICU_DATA_FILTER_FILE when that directory is replaced by the separate data zip.
if [ ! -f "$work_dir/.data-replaced" ]; then
  rm -rf "$work_dir/icu/source/data"
  python3 - "$data_zip" "$work_dir/icu/source" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    archive.extractall(sys.argv[2])
PY
  touch "$work_dir/.data-replaced"
fi

build_dir=$work_dir/build
mkdir -p "$build_dir"
cd "$build_dir"
if [ ! -f config.status ]; then
  ICU_DATA_FILTER_FILE="$repo_root/scripts/icu4c/filter-collation.json" \
    "$work_dir/icu/source/configure" \
    --prefix="$prefix" \
    --enable-static \
    --disable-shared \
    --disable-tests \
    --disable-samples \
    --disable-extras
fi
make -j"${MODUS_ICU_BUILD_JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)}"
make install

mkdir -p "$prefix/licenses"
for license in LICENSE LICENSE.html; do
  if [ -f "$work_dir/icu/$license" ]; then cp "$work_dir/icu/$license" "$prefix/licenses/"; fi
done
touch "$prefix/.complete"
printf '%s\n' "$prefix"
