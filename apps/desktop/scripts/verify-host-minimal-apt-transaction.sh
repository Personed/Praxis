#!/usr/bin/env bash
# Factual host-minimal verification of the packaged .deb transaction.
#
# Scenario required by the packaging adjudication: `apparmor` is ABSENT from
# the host when the transaction starts, and the same apt transaction installs
# both `apparmor` (pulled by Pre-Depends) and the modus package. The
# Pre-Depends ordering guarantees apparmor is configured before the modus
# preinst runs — which is exactly what the preinst's parser-capability probe
# needs on Ubuntu 22.04 minimal hosts.
#
# Fail-closed: any step that cannot establish the factual precondition, or any
# assertion that does not hold, exits non-zero. No product mocking: this runs
# the real apt/dpkg transaction against the real bundled .deb.
#
# Usage: verify-host-minimal-apt-transaction.sh <path-to.deb> [evidence-dir]
set -euo pipefail

deb_path="${1:-}"
evidence_dir="${2:-host-minimal-evidence}"

if [ -z "$deb_path" ] || [ ! -f "$deb_path" ]; then
  echo "host-minimal: .deb not found: '$deb_path'" >&2
  exit 1
fi

mkdir -p "$evidence_dir"

SUDO=""
if [ "$(id -u)" != "0" ]; then
  if ! command -v sudo >/dev/null 2>&1; then
    echo "host-minimal: root or sudo required for a real apt transaction" >&2
    exit 1
  fi
  SUDO="sudo"
fi

export DEBIAN_FRONTEND=noninteractive

# --- Step 1: establish the factual precondition — apparmor absent. -----------
if dpkg-query -W -f='${Status}' apparmor 2>/dev/null | grep -q "install ok installed"; then
  echo "host-minimal: apparmor installed; purging to establish precondition"
  if ! $SUDO apt-get purge -y apparmor; then
    echo "host-minimal: FAIL-CLOSED: could not purge apparmor; precondition unestablished" >&2
    exit 1
  fi
fi
if dpkg-query -W -f='${Status}' apparmor 2>/dev/null | grep -q "install ok installed"; then
  echo "host-minimal: FAIL-CLOSED: apparmor still installed after purge" >&2
  exit 1
fi
echo "host-minimal: precondition established — apparmor absent"

# Purge any previous modus installation so the transaction is factual.
$SUDO apt-get purge -y modus >/dev/null 2>&1 || true

# Record factual host state before the transaction.
{
  echo "sysctl_restrict_unprivileged_userns=$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo absent)"
  echo "apparmor_parser=$(command -v apparmor_parser || echo absent)"
  echo "pre_transaction_apparmor=absent"
  date -u +"transaction_start=%Y-%m-%dT%H:%M:%SZ"
} | tee "$evidence_dir/host-state.txt"

# --- Step 2: single-transaction install of the real .deb. --------------------
# apt resolves the package dependencies (including Pre-Depends: apparmor) and
# orders configuration so that apparmor is fully configured before the modus
# preinst executes. This is the scenario the repackaging exists to support.
if ! $SUDO apt-get install -y "$deb_path" 2>&1 | tee "$evidence_dir/apt-transaction.log"; then
  echo "host-minimal: FAIL: apt transaction failed" >&2
  exit 1
fi

# --- Step 3: factual assertions. ---------------------------------------------
failures=0

if dpkg-query -W -f='${Status}' apparmor 2>/dev/null | grep -q "install ok installed"; then
  echo "host-minimal: PASS: apparmor installed by the same transaction"
else
  echo "host-minimal: FAIL: apparmor NOT installed after transaction" >&2
  failures=$((failures + 1))
fi

if dpkg-query -W -f='${Status}' modus 2>/dev/null | grep -q "install ok installed"; then
  echo "host-minimal: PASS: modus installed"
else
  echo "host-minimal: FAIL: modus NOT installed after transaction" >&2
  failures=$((failures + 1))
fi

# Ordering evidence: dpkg log lines for this transaction. Pre-Depends means
# apparmor is configured before modus's preinst ran; record factually.
if [ -f /var/log/dpkg.log ]; then
  grep -E "apparmor|modus" /var/log/dpkg.log | tail -40 >"$evidence_dir/dpkg-ordering.log" 2>/dev/null || true
fi

echo "host-minimal: evidence written to $evidence_dir"

# --- Step 4: cleanup — purge modus so reruns stay factual. -------------------
$SUDO apt-get purge -y modus >/dev/null 2>&1 || true

if [ "$failures" -gt 0 ]; then
  echo "host-minimal: FAIL-CLOSED: $failures assertion(s) failed" >&2
  exit 1
fi
echo "host-minimal: all assertions passed"
