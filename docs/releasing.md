# Releasing Modus Desktop

Releases are built by `.github/workflows/release.yml` when a `vX.Y.Z` tag is pushed.
The workflow builds the Tauri bundles for macOS arm64/x64, Windows x64 and Linux x64,
generates the update feeds, uploads every installer and publishes the GitHub release
directly. The build matrix is the release gate: it fails before creating the release
if a platform artifact, updater signature or required compatibility artifact is
missing.

## v1 supported platform

**v1 is supported on Linux x86_64 only.** No other operating system or architecture
combination is a supported or announced v1 target. The release workflow mechanically
builds macOS and Windows artifacts as part of its existing matrix, and the signing and
updater sections below document that pipeline machinery faithfully — but the existence
of those artifacts is not support for, nor an announcement of, Windows or macOS as v1
platforms.

The supported Linux x86_64 packages are:

- `Modus_<v>_amd64.AppImage` — the updater-enabled artifact and the preferred install
  for automatic updates, published with its `.sig` Tauri updater signature and
  referenced by the `latest.json` Tauri feed and the `latest-linux.yml` compatibility
  feed. The `.sig` is the Tauri updater signature, not an OS-level package signature;
- `Modus_<v>_amd64.deb` — a package-manager install whose updates are manual or
  assisted, as documented in the Linux updater section below: deb installations
  cannot replace themselves without root, so the app offers the release page instead.

The pipeline can also produce and upload an RPM mechanically, but it is not a
supported, validated or recommended v1 package.

A clean-install probe on Ubuntu 24.04 is the documented validation target for the
Linux x86_64 packages where applicable.

## Cutting a release

1. Align the stable version, without the `v`, in the root `package.json`,
   `package-lock.json`, `apps/desktop/package.json` and
   `apps/desktop/src-tauri/tauri.conf.json`, then merge that change to `main`.
2. Tag the merged commit and push the tag only after the release decision has been
   made:

   ```bash
   git tag v0.1.22
   git push origin v0.1.22
   ```

3. Wait for the **release** workflow. It fails before creating the release if a
   platform artifact, updater signature or required compatibility artifact is missing.
4. Inspect the published release assets and update feeds after the workflow completes.

The tag version must match the version baked into the bundles. Mismatches fail the
asset generation because the expected installer names cannot be found.

## v1 Linux plugin execution scope

v1 does not support production execution of external/community plugins. The Linux
x86_64 worker-isolation machinery is validated as enforcement evidence and admission
plumbing only; it is not an external-plugin ingress feature. External plugin
admission remains default-deny/fail-closed: no external catalog is discovered as a
supported user feature, no caller-selected artifact is admitted for production
execution, and `execute_plugin_catalog` coverage is validation plumbing rather than
a supported plugin loading path. Windows and macOS remain outside the v1 plugin
execution scope and fail closed.

Production admission opening, real external catalog ingress, fs-write/network/process
brokers, WASI, pivot_root/rootfs and cross-platform sandboxing are not part of v1.

A Linux x86_64 release candidate must have a green `plugin-sandbox-probe-linux.yml`
run, dispatched manually with `RUN_LINUX_PROBE`, on the exact release-candidate SHA.
Because that workflow is manual `workflow_dispatch`, this is a release-decision
requirement, not an automatic CI gate on `main`. Dispatch it on a ref whose head is
the exact candidate SHA; if `main` has advanced, use a temporary release-candidate
branch or tag pointing at that SHA. Record the run id and the uploaded
`plugin-sandbox-probe-linux` artifact in the release decision before tagging. The
`sandbox probe compile-only` job in `ci.yml` is not a substitute for this dynamic
probe.

## What gets uploaded

The exact Tauri bundle names are versioned with underscores, while the repackaged mac
update zips use electron-builder's historical dash-separated shape:

| Platform | Principal assets |
| --- | --- |
| macOS arm64 / x64 | `Modus_<v>_aarch64.dmg`, `Modus_<v>_x64.dmg`, plus `Modus-<v>-mac-arm64.zip` and `Modus-<v>-mac-x64.zip` for the compatibility updater |
| Windows x64 | `Modus_<v>_x64-setup.exe` (the NSIS installer consumed by the updater); the MSI is also uploaded as a manual artifact |
| Linux x64 | `Modus_<v>_amd64.AppImage` (the updater artifact) and `Modus_<v>_amd64.deb`; the RPM is also uploaded as a manual artifact |
| Tauri updater | `latest.json` plus the signed `.app.tar.gz`, NSIS or AppImage payloads it references |
| Electron compatibility updater | `latest.yml`, `latest-mac.yml` and `latest-linux.yml` |

## Electron-to-Tauri update bridge

Release `v0.1.21` and older stable installations are Electron builds. They do not read
Tauri's `latest.json`; they read the electron-updater `latest*.yml` feeds. The release
workflow therefore runs `apps/desktop/scripts/release/electron-updater-bridge.mjs`
after `latest-json.mjs`. The bridge fails the release instead of publishing a
manual-download-only update when a required artifact is absent or malformed.

### Windows

electron-updater 6.8.9 starts the downloaded installer as:

```text
<setup.exe> --updated /S --force-run
```

Tauri's stock NSIS installer does not use `--force-run` and normally installs to its
own per-user directory. `apps/desktop/src-tauri/nsis/electron-migration.nsh` handles
that handoff during the Tauri installation:

- reads the existing Electron install location from electron-builder's deterministic
  registry key `Software\c3f4e9e1-0c0f-562d-b301-a44ff0907019` (derived from app id
  `dev.modus.desktop`), falling back to the default one-click Electron location
  `%LOCALAPPDATA%\Programs\@modusdesktop`;
- installs over that directory so the update replaces the Electron installation;
- removes the superseded Electron uninstall registration and `Uninstall Modus.exe`;
- relaunches the newly installed Tauri binary because Tauri's stock installer only
  understands its own `/R` relaunch flag.

The bridge is designed for the default per-user Electron installations. A per-machine
installation can be discovered in `HKLM`, but Tauri's current-user installer cannot
write to a protected machine directory without elevation; such installations need a
manual installer. The migration does not attempt to wipe every obsolete Electron file
in the install directory; the Tauri installer writes its own executable, resources,
shortcuts and uninstall registration.

### macOS

The installed Electron app does not use Squirrel.Mac for these unsigned builds. It
selects a zip from `latest-mac.yml`, verifies sha512/size, checks the bundle id,
version and code signature, then swaps `/Applications/Modus.app` with its own detached
installer.

Tauri publishes updater payloads as `.app.tar.gz`, which that installer cannot use.
The bridge extracts each real Tauri archive and repackages it as a zip while preserving
symlinks. It refuses the release unless the archive contains exactly one `Modus.app`,
`CFBundleIdentifier` is `dev.modus.desktop`, `CFBundleShortVersionString` equals the
release version, and the executable exists with an executable bit.

There is no Developer ID certificate or notarization yet. Both macOS architectures are
therefore ad-hoc signed (`bundle.macOS.signingIdentity: "-"` in `tauri.conf.json`),
matching the last Electron release line. This matters for x64 as well as arm64: an
unsigned x64 bundle would fail the installed updater's `codesign --verify --deep
--strict` check. Each macOS release job verifies the signed `.app` before uploading
its bundles.

### Linux

AppImage installs consume `Modus_<v>_amd64.AppImage` through `latest-linux.yml` and are
replaced in place by electron-updater. Debian package installations cannot replace
themselves without root; the existing app offers the release page instead, so the deb
is listed in the feed as a downloadable artifact but is not the preferred updater
payload.

## Unsigned-build limitations

- **Windows:** installers are not Authenticode-signed, so SmartScreen can warn on a
  manual first install. The last Electron release line uses electron-updater 6.8.9,
  which skips publisher verification when the installed `app-update.yml` has no
  `publisherName`; do not add one until a real certificate exists.
- **macOS:** builds are not Developer ID-signed or notarized. First launches of a
  manually downloaded app can require right-click → *Open* or removing the quarantine
  attribute. The compatibility updater removes quarantine only for its own verified
  in-place update path.

Published releases are immutable in practice. If a published asset or feed is wrong,
bump the version and cut the next release instead of rewriting the published release.
