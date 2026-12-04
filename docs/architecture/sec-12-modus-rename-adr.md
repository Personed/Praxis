# SEC-12 ADR: binary rename to `modus`

## Status

Accepted for SEC-12 fatia 1; implementation and release-gate validation in the introducing PR.

## Context

The Linux/Windows executable inherited the Cargo package default name `app`, while the product, updater artifacts, bundle identifier and user-facing install identity are already `Modus`/`dev.modus.desktop`. Keeping `/usr/bin/app` and `app.exe` is ambiguous, weakens installation lifecycle validation, and blocks the following packaging hardening slices.

## Decision

Rename the production executable target to `modus` while keeping the Cargo package name `app` as an internal workspace identifier. The public product identity remains `Modus`; installers and updater metadata continue to use the existing `Modus_*` artifact names. Windows migration cleanup removes the superseded Tauri `app.exe` payload in addition to the older Electron payload. Linux release validation installs a synthetic pre-rename package containing `/usr/bin/app`, upgrades to the real package containing `/usr/bin/modus`, and fails if the old executable or package-owned stale sentinel paths survive.

## Namespace evidence

`apps/desktop/scripts/verify-modus-package-namespace.mjs` checks the official Debian and Ubuntu package search indexes and requires the near-match `elpa-modus-themes` as a negative control so an empty or malformed result cannot pass vacuously. Current result:

```text
Debian trixie/stable: exact package name modus absent (near-match elpa-modus-themes observed)
Ubuntu noble/24.04: exact package name modus absent (near-match elpa-modus-themes observed)
```

## Consequences

- New Linux installations expose `/usr/bin/modus` instead of `/usr/bin/app`.
- New Windows installations expose `modus.exe` instead of `app.exe`; migration cleanup explicitly removes the old Tauri executable, while the legacy Electron `Modus.exe` is overwritten rather than deleted because Windows treats it as the same filename as `modus.exe`.
- The release gate now validates namespace availability, real `.deb` install, synthetic pre-rename upgrade, fresh install and purge cleanup.
- AppArmor/profile work remains outside this slice and must target the final `modus` binary path.
