# Linux AppArmor packaging — factual mediation contract

The `.deb` ships `/etc/apparmor.d/modus`, a profile whose only effect is to
opt `/usr/bin/modus` into unprivileged user namespaces on Ubuntu hosts that
restrict them by default (`flags=(default_allow)`; mandatory confinement
stays in the worker's Landlock/seccomp boundary).

## Factual mediation detection

The kernel mediates unprivileged user namespaces only when
`/proc/sys/kernel/apparmor_restrict_unprivileged_userns` exists **and** its
value is `1`. Existence alone is not mediation: on Ubuntu 22.04 the sysctl
exists with value `0` and nothing is enforced. The maintainer scripts
therefore decide on the factual value, never on existence.

## Ubuntu 22.04 vs 24.04 nuance

- The policy requires AppArmor ABI 4 constructs (`userns` rule,
  `flags=(default_allow)`). Parser 3.0.x shipped with Ubuntu 22.04 rejects
  `default_allow` and cannot parse `userns` even with `abi <abi/3.0>`, and
  `/etc/apparmor.d/abi/4.0` does not exist there. The protection is
  **inexpressible** on parser 3.0.x — this is a capability fact, not a
  packaging choice.
- Ubuntu 22.04 is therefore installable **only when userns mediation is
  off** (sysctl absent or `0`, the distribution default). Installing without
  loading the profile is not a degradation in that state because the kernel
  is not restricting anything.
- If a user enables mediation (`sysctl kernel.apparmor_restrict_unprivileged_userns=1`)
  on a host whose parser cannot express the policy, the package correctly
  refuses installation in `preinst` — before unpack — instead of failing in
  `postinst` and leaving the package half-configured (which contaminates all
  subsequent apt operations, including the Kiri runtime install). The host
  then requires Ubuntu 24.04+ / AppArmor ABI 4, or an upgraded apparmor
  stack. The installer never recommends weakening kernel mediation: that
  security decision belongs to the host administrator, outside the product.

## Why `Pre-Depends: apparmor` exists — do not remove

Debian Policy orders only package **configuration** for `Depends`; a
`preinst` script may not rely on it. The modus `preinst` probes
`apparmor_parser` capability when mediation is factually active, so on a
minimal host where apparmor is installed in the same apt transaction, plain
`Depends` would not guarantee the parser exists before `preinst` runs — the
install could fail unduly. `Pre-Depends` is the only field that orders
installation before `preinst`. Tauri's DebConfig does not expose the field,
so `apps/desktop/scripts/postprocess-linux-deb-predepends.mjs` rewrites the
control member of every bundled `.deb` deterministically in the
build/release pipeline (never manually), verifying that the data payload and
every other control member remain byte-identical and failing the build
closed if the rewrite or verification fails.

## Maintainer script contract

| Script | Behavior |
| --- | --- |
| `preinst` | No-op when mediation is absent/`0`. When active (`1`): verifies `apparmor_parser` exists and factually compiles a probe policy using the exact ABI 4 constructs (`apparmor_parser -Q`), failing fast with a clear message otherwise. |
| `postinst` | Loads `/etc/apparmor.d/modus` with `apparmor_parser -r` only when mediation is factually active; fails if the load fails (preinst already excluded incapable parsers). Skips the load with a clear message when mediation is absent/`0`. |
| `prerm` | Removes the profile only when factually loaded, preferring the kernel's own `/sys/kernel/security/apparmor/profiles` listing over `aa-status`, and never depending on the current sysctl value alone (it may have changed since the load). Never blocks purge when the profile was never loaded; fails honestly if a loaded profile cannot be removed rather than ignoring active enforcement. |
