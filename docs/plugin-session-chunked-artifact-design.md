# Chunked artifact transfer with hash binding — design analysis v3.1 (PR-B)

_v3: added the Execute-reference cross-binding requirement (artifact_ref
must exactly equal the assembled stream metadata, derived host-side from
the approved admission — never worker input), the divergent-reference
proof, and the exact base64 constant arithmetic (174 764 chars). v2
incorporated the v1 review: corrected inline-ceiling arithmetic, explicit
extraction boundary before payload validation, independent chunk bounds,
formal state machine, and chunk integrity semantics._

## Problem

The session protocol carries the artifact inline in the `Execute` frame
payload (`artifact_base64`). The effective inline ceiling is **not** the
frame budget: `begin_execution` applies
`serialize_bounded(payload, MAX_RESULT_BYTES)` with
`MAX_RESULT_BYTES = 64 * 1024 = 65 536` bytes, and frame decode repeats the
same validation. Exact arithmetic for the payload
`{"artifact_base64": <b64>, "export": <s>, "fuel_limit": <u64>, "memory_limit_bytes": <u64>}`:

```
base64_len(X) = 4 * ceil(X / 3)
json_overhead ≈ 100 bytes (keys, quotes, digits, comma structure)
4 * ceil(X / 3) + 100 ≤ 65 536  ⇒  X ≤ ~49 000 bytes  (≈ 47.9 KiB raw)
```

So inline transfer effectively caps at roughly **45–48 KiB raw** depending
on exact digits/whitespace — far below the opcode path's
`MAX_WASM_ARTIFACT_BYTES = 16 MiB`. The earlier `MAX_IPC_FRAME_BYTES / 2`
estimate was wrong: the payload bound, not the frame bound, is the
governing constraint. The worker-side artifact handling already supports
16 MiB (`MAX_SESSION_ARTIFACT_BASE64_CHARS`); the constraint is purely
host→worker transfer framing. Closing this gap is a precondition for the
production catalog port (S2-P1, #1162 held as draft).

## Requirements

1. **Hash binding end-to-end**: the bytes the worker compiles must be
   exactly the bytes the host validated against the signed manifest
   SHA-256 — verified fail-closed before any compile.
2. **Bounded allocation**: assembly never allocates beyond
   `MAX_WASM_ARTIFACT_BYTES`; oversized metadata fails closed *before*
   allocation, not after.
3. **Pre-transfer controls unchanged**: chunks flow only after the
   assessed session exists (the transport is already the assessed exact
   process).
4. **Deadline discipline**: total transfer bounded by the caller deadline;
   per-frame write/read budgets unchanged. A stalled worker never blocks
   the host past its deadline. (Proof of the full 16 MiB transfer fitting
   the 10 s approved deadline is part of the implementation evidence.)
5. **Fail-closed ordering/state machine** as formalized below.
6. **No frame format break**: chunk frames use the existing
   length-prefixed framing and stay within `MAX_IPC_FRAME_BYTES` (256 KiB);
   `PROTOCOL_VERSION` governs the new frame type (no graceful degradation —
   supervisor and worker ship together).

## Decision record (from design review)

- **Chunk size**: fixed conservative `ARTIFACT_CHUNK_RAW_BYTES = 128 KiB`
  initially; no dynamic sizing. 16 MiB / 128 KiB = **exactly 128 chunks**
  worst case (the v1 "~86 chunks" figure was arithmetic noise and is
  corrected).
- **Orchestration**: inside the session execute path, but only behind an
  explicit artifact-extraction boundary *before* payload validation —
  never by smuggling oversize payloads past `serialize_bounded` (see
  "Extraction boundary").
- **Dual mode preserved**: inline for small artifacts, chunked above the
  inline ceiling; the worker rejects both/neither/conflicting artifact
  fields.
- **Version bump without graceful degradation**: acceptable — the two
  binaries ship together.

## Design

### New frame

```rust
HostFrame::ArtifactChunk {
    protocol_version: u16,
    chunk_index: u32,
    total_chunks: u32,
    artifact_sha256: String,   // identical in every chunk; per-frame self-validating
    artifact_size: u64,        // total raw bytes; identical in every chunk
    data_base64: String,       // exactly ARTIFACT_CHUNK_RAW_BYTES decoded
                               // for every non-final chunk; 1..=chunk_size for the final one
}
```

**No `sequence` field.** The pipe is strictly ordered and `chunk_index`
already enforces sequencing; a separate monotonic sequence duplicates that
function and creates ambiguity with `next_execution_sequence` (execution
sequencing starts only at the `Execute` frame). Ordering violations are
detected by index mismatch, not by a parallel sequence space.

### Independent chunk bounds (not governed by MAX_RESULT_BYTES)

`ArtifactChunk` frames are validated against their own explicit constants,
deliberately independent of `MAX_RESULT_BYTES`:

```
ARTIFACT_CHUNK_RAW_BYTES        = 128 * 1024                     // 128 KiB raw per chunk
ARTIFACT_CHUNK_MAX_BASE64_CHARS = 4 * ceil(ARTIFACT_CHUNK_RAW_BYTES / 3)
                                = 4 * ceil(131 072 / 3) = 4 * 43 691 = 174 764  // exact
MAX_ARTIFACT_CHUNKS             = ceil(16 MiB / 128 KiB) = 128
```

Justification for differing from `MAX_RESULT_BYTES`: that constant bounds
*invocation results and execute payloads* — host→worker or worker→host
application-level values that must stay small because they are marshalled,
copied, and held in memory per pending request. Blob transfer is a
different channel class: exactly one blob per session, streamed once, no
per-pending multiplication. The governing hard bound for chunk frames is
the frame ceiling `MAX_IPC_FRAME_BYTES` (256 KiB), which a max-size chunk
frame (~175 KiB base64 + metadata ≈ 176 KiB total) respects with wide
margin. `MAX_RESULT_BYTES` continues to apply to the `Execute` payload
itself — which is small in chunked mode because it carries only the
artifact reference.

Validation before buffer extension, per chunk, fail-closed:

- `artifact_sha256` and `artifact_size` identical across all chunks and
  hex/length well-formed;
- `artifact_size ≤ MAX_WASM_ARTIFACT_BYTES` — checked before *any*
  allocation;
- `total_chunks` identical across chunks, `1 ≤ total_chunks ≤
  MAX_ARTIFACT_CHUNKS`, and consistent with `artifact_size`
  (`(total_chunks - 1) * CHUNK < artifact_size ≤ total_chunks * CHUNK`);
- `chunk_index` strictly sequential from 0 — a reorder, gap, or duplicate
  rejects at the violating frame;
- non-final chunks decode to exactly `ARTIFACT_CHUNK_RAW_BYTES`; the
  final chunk to `artifact_size - (total_chunks - 1) * CHUNK` (1..=CHUNK);
- cumulative decoded bytes never exceed `artifact_size` — checked before
  extending the assembly buffer.

After the final chunk: SHA-256 of the assembled bytes must equal
`artifact_sha256`, and total length must equal `artifact_size` — both
verified before compile, fail-closed.

**Cross-binding with the Execute reference**: `Execute.artifact_ref.sha256`
and `artifact_ref.size` must exactly equal the assembled stream's
`artifact_sha256`/`artifact_size` metadata — a divergence means the host
is executing a different artifact than the one transferred and is
rejected before compile. The reference values are not worker-input truth:
host-side they are derived from the approved admission (the signed
manifest's validated SHA-256 and the exact artifact bytes validated
pre-spawn), never from worker or catalog-input data at execution time;
the worker treats them solely as a consistency cross-check against the
transfer it actually received. The end-to-end binding chain is therefore:
manifest signature → host pre-spawn validation → transfer metadata →
assembled bytes hash → Execute reference — every link verified
fail-closed.

### Extraction boundary (explicit, before payload validation)

The v1 design was contradictory: it proposed caller-facing inline
`artifact_base64` with a split inside `execute_until`, but
`begin_execution` validates the payload before any split could happen.
The corrected boundary:

**The artifact never enters the `Execute` payload as bytes above the
inline ceiling.** The host-side execute path gains an explicit artifact
parameter separate from the logical payload — conceptually:

```rust
enum ExecuteArtifact {
    /// Small artifacts: carried inline in the Execute payload as today.
    Inline(Vec<u8>),
    /// Large artifacts: transferred as chunks before Execute; the payload
    /// carries only the reference.
    Chunked { bytes: Vec<u8>, sha256: String },
}
```

`execute_assessed_worker`/`WorkerSession::execute_until` (or a generic
blob-transfer hook on the session — see below) classifies the artifact
**before** `begin_execution` is ever called:

- `Inline` → payload keeps `artifact_base64` exactly as today; no chunk
  frames; validation unchanged.
- `Chunked` → the session writes all `ArtifactChunk` frames first, then
  calls `begin_execution` with a payload whose artifact field is
  `artifact_ref: { "sha256": <hex>, "size": <u64>, "chunked": true }`
  — small, well within `MAX_RESULT_BYTES`. `serialize_bounded` is never
  bypassed, weakened, or special-cased.

The mechanism is a **generic blob-transfer hook on the session**, not
wasm-field special-casing inside the dispatcher: the session transport
layer understands "write these chunks for blob hash H before the next
Execute"; the interpretation of `artifact_ref` inside the payload stays
capability-specific (the `plugin.wasm.invoke` worker code reads the
assembled blob instead of an inline field). The dispatcher never inspects
wasm payload semantics.

The classification threshold: artifacts whose base64 payload encoding
fits the exact inline arithmetic above (conservatively
`raw ≤ 45 KiB`) stay inline; everything above goes chunked. Both paths
are always available — there is no behavioral regression for small
plugins.

### Worker-side state machine (formal)

```
states: AwaitingHello → Ready → transferring → executing → complete
(chunks are legal exactly in the Ready/transferring pre-Execute window)
```

Rules, all fail-closed (violation → worker exits before processing /
host closes session and terminates):

1. `ArtifactChunk` is valid only in `Ready` or `transferring` state —
   i.e. after the Hello/Ready exchange and **before the first `Execute`
   frame** of the session. The first chunk transitions `Ready →
   transferring`; subsequent chunks are valid only in `transferring`;
   completion of assembly keeps the session in `transferring` until the
   `Execute` arrives (there is no separate "assembled" state — the
   pre-execute phase is one logical transfer window).
2. Exactly **one blob per session**: a second chunk stream (a chunk
   arriving after assembly completed, or after `Execute` was received)
   is a protocol violation.
3. An `Execute` carrying `artifact_ref` with incomplete assembly (fewer
   chunks than `total_chunks` received) fails closed before compile.
4. An `Execute` carrying inline `artifact_base64` after any chunk was
   received fails closed (mixed modes rejected); symmetrically an
   `ArtifactChunk` after an inline-mode `Execute` is a violation.
5. Both/neither/conflicting artifact fields in the `Execute` payload
   (inline and ref present, or neither) are rejected.
6. No interleaving: `ArtifactChunk` frames never appear between `Execute`
   and `ExecutionComplete`; invocation traffic exists only during
   execution, chunks only before it — the disjointness is structural.
7. `chunk_index` strictly sequential from 0; `total_chunks`,
   `artifact_sha256`, `artifact_size` constant across the stream.
8. The worker compiles only after hash+size verification succeeds and
   the `Execute.artifact_ref` cross-check against the assembled stream
   passes; compile/execute then proceeds exactly as today, including
   fuel/memory cross-checks.

### Deadline analysis

Worst case 16 MiB = 128 chunks ≈ 22.5 MiB base64 on the wire. Pipe
throughput between two local processes is multiple GiB/s with a draining
reader; even with per-frame poll overhead the transfer completes in tens
of milliseconds. The approved 10 s total execution deadline therefore
covers worst-case transfer with orders of magnitude of headroom.
This throughput estimate is analysis only — NOT evidence: the
implementation proof must include measured full-ceiling 16 MiB transfer
timing inside the approved deadline on the real Linux path, plus a
stalled-transfer test showing the write side surfaces a bounded timeout
rather than hanging.

## Non-vacuous proof plan (implementation PR)

- Positive: multi-chunk artifact (~1 MiB real wasm or padded fixture)
  assembles, hash-verifies, compiles, executes with correct results on
  the real Linux process-backed path; chunk count and per-chunk sizing
  verified in evidence telemetry.
- Full-ceiling transfer: a 16 MiB artifact transfers within the approved
  deadline (timing evidence in the smoke output).
- Mid-transfer hash mismatch (bit-flipped chunk payload): worker fails
  closed before compile; no execution; termination+reap verified.
- Truncated transfer (final chunk missing): `Execute` with incomplete
  assembly fails closed; bounded teardown.
- Reordered/duplicated `chunk_index`: rejected at the violating frame.
- Wrong-size non-final chunk or inconsistent `total_chunks`/
  `artifact_size`: rejected before allocation beyond budget.
- Divergent reference: `Execute.artifact_ref` whose sha256 or size does
  not match the assembled stream's metadata is rejected before compile;
  no execution, bounded teardown.
- Inline regression: small artifacts execute inline with zero chunk
  frames; mixed-mode Execute rejected.
- Stalled transfer: host write deadline surfaces `TimedOut` bounded —
  never a hang.
