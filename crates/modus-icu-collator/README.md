# `modus-icu-collator` validation harness

This crate is **validation harness only**. It implements the
`modus_mcp_core::trust::Utf16Collator` boundary using ICU4C, but it is not a
production implementation and activation is blocked.

## Isolation and activation boundary

`modus-icu-collator` may depend on `modus-mcp-core`. Nothing in the production
Tauri app, sidecar, IPC commands, trust decision, reducer, writers, process
management, canonicalization path, or production feature flags may depend on
this crate. `scripts/check-icu-collator-isolation.mjs` is the CI dependency
graph guard and optionally scans a supplied production artifact for ICU linkage.

There is intentionally zero activation: no routing, no production feature flag,
no trust decision use, and no fallback path. The crate must never be used as
its own oracle. Validation always compares it with the distributed Node/ICU
runtime.

## Pinned ICU

The harness requires exactly ICU4C 78.3. `scripts/icu4c/build-unix.sh` and
`scripts/icu4c/build-windows.ps1` download these pinned release artifacts:

- `icu4c-78.3-sources.tgz` SHA-256 `3a2e7a47604ba702f345878308e6fefeca612ee895cf4a5f222e7955fabfe0c0`
- `icu4c-78.3-data.zip` SHA-256 `9d8b3899096aeb83e4e21ef8a40fec9e03b28db18c48452efac882ce25a91e27`

The scripts replace the source-tree prebuilt data with the separate data zip,
then apply `scripts/icu4c/filter-collation.json`. Keeping `ucadata`/`coll` plus
`misc`/`cnvalias` is required for a successful build and for the measured
tailoring set. This is not arbitrary full ICU data. Static linking is required;
the crate build script refuses to use implicit system ICU discovery and
requires `MODUS_ICU4C_PREFIX`. Runtime startup also fails unless ICU reports
version 78.3.

ICU license files are copied into the install prefix by the build scripts.

## Oracle and corpus

`apps/desktop/scripts/generate-icu-collator-corpus.mjs` is the oracle generator.
It fails unless Node is 24.21.x and ICU is 78.3, matching the CI/runtime target.
Its deterministic seed and algorithm are versioned in the script. The default
gate is 5,000 random pairs for each of nine locales plus directed cases:
`en-US`, `tr-TR`, `sv-SE`, `zh-CN`, `da-DK`, `lt-LT`, `pt-BR`,
`de-DE-u-co-phonebk`, and `es-ES-u-co-trad` — more than 45,000 comparisons per
platform. The generator covers ASCII, case, punctuation, digits, controls,
combining/normalization-equivalent strings, Han BMP, extension/high-plane and
implicit-weight-sensitive cases. Directed Han/high-plane cases that diverged in
formatjs/icu4x/mozjs are included explicitly.

The same generator produces canonical shadow cases. The Rust harness computes
canonical JSON, fingerprint and trust key through `modus-mcp-core` using this
collator and compares byte-for-byte with Node output, without activating any
production path.

## Soundness, threading and UTF-16 boundaries

ICU documents that one `UCollator` instance must not be shared across threads.
`IcuUtf16Collator` therefore is neither `Send` nor `Sync`; multithreaded
validation opens one collator per thread. The Rust wrapper owns the ICU handle,
closes it in `Drop`, and exposes no raw ICU pointer through the safe API. FFI
and unsafe code remain encapsulated in this validation crate.

The comparator accepts raw UTF-16 units and therefore can measure lone
surrogates. The broader canonical JSON contract cannot: `serde_json` and Rust
`String` cannot represent lone surrogates. If arbitrary JavaScript string input
must be byte-exact rather than the valid typed `McpServerConfig` contract, that
remains a separate activation blocker independent of collation.

## Local validation

```sh
scripts/icu4c/build-unix.sh /tmp/modus-icu-build /tmp/modus-icu-install
node apps/desktop/scripts/generate-icu-collator-corpus.mjs /tmp/modus-icu-corpus
MODUS_ICU4C_PREFIX=/tmp/modus-icu-install \
  cargo test -p modus-icu-collator
MODUS_ICU4C_PREFIX=/tmp/modus-icu-install \
  cargo run --release -p modus-icu-collator --bin icu_zero_diff -- \
  /tmp/modus-icu-corpus/collation-corpus.jsonl \
  /tmp/modus-icu-corpus/canonical-shadow-cases.json
node scripts/check-icu-collator-isolation.mjs
```

## Measured macOS arm64 validation artifact

The current local release harness is 5.1 MiB uncompressed and 1.93 MiB gzip
after stripping on macOS arm64. This includes the filtered collation data and
the Rust harness. CI records the corresponding measurement on every platform;
the initial regression limit is 3 MiB gzip on Unix and 12 MiB uncompressed on
Windows pending exact MSVC artifact measurements.

A passing harness is necessary but not sufficient for activation. Production
use additionally requires independent review, the full Windows/macOS/Linux
matrix, artifact packaging measurements, and an explicit activation decision.
