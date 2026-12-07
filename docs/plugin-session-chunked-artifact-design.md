# PR-B design analysis: chunked artifact transfer with hash binding

## Problem

The session protocol carries the artifact inline in the `Execute` frame payload
(`artifact_base64`). Frames are bounded by `MAX_IPC_FRAME_BYTES` (256 KiB) and
payloads by `MAX_RESULT_BYTES` (64 KiB) — so transferable artifacts are limited
to roughly 128 KiB, while the opcode path accepts `MAX_WASM_ARTIFACT_BYTES`
(16 MiB). The worker-side artifact handling already supports 16 MiB
(`MAX_SESSION_ARTIFACT_BASE64_CHARS`); the constraint is purely transport
framing. Closing this gap is a precondition for the production catalog port
(S2-P1, #1162 held as draft).

## Requirements

1. **Hash binding end-to-end**: the bytes the worker compiles must be exactly
   the bytes the host validated against the signed manifest SHA-256. The
   binding must be verified fail-closed before any compile — a corrupted,
   truncated, reordered, or substituted transfer can never execute.
2. **Bounded allocation**: assembly must never allocate beyond
   `MAX_WASM_ARTIFACT_BYTES` (plus decode overhead); oversized or lying
   chunk metadata fails closed before allocation, not after.
3. **Pre-transfer controls unchanged**: chunks flow only after the assessed
   session exists — the transport is already the assessed exact process, so
   chunk transfer inherits the same boundary as the current inline Execute.
4. **Deadline discipline**: total transfer time is bounded by the caller
   deadline; each frame write/read keeps per-operation budget semantics.
   A stalled worker cannot block the host past its deadline.
5. **Fail-closed ordering**: chunks before Execute, exactly one blob per
   session (one execution per session generation), no interleaving with
   invocation traffic.
6. **No frame format break**: chunk frames stay within the existing
   length-prefixed framing and `MAX_IPC_FRAME_BYTES` bound; protocol version
   governs the new frame type.

## Design options considered

### Option 1 — protocol-level chunked blob frames (recommended)

New `HostFrame::ArtifactChunk`:

```rust
ArtifactChunk {
    protocol_version: u16,
    sequence: u64,        // monotonic within the blob transfer phase
    chunk_index: u32,
    total_chunks: u32,
    artifact_sha256: String,  // repeated in every chunk — binding is explicit per frame
    data_base64: String,      // bounded per-chunk payload
}
```

Host side (`execute_until` / `execute_assessed_worker`): when the
`plugin.wasm.invoke` payload artifact exceeds the inline ceiling, the host
splits the artifact into fixed-size chunks (raw bytes base64-encoded per
chunk, sized so each encoded frame stays under `MAX_IPC_FRAME_BYTES` —
e.g. 128 KiB raw → ~170 KiB base64 → frame well under 256 KiB) and writes
all `ArtifactChunk` frames before the `Execute` frame. The Execute payload
then carries `artifact_sha256` + `artifact_chunked: true` instead of
`artifact_base64`.

Worker side: accumulates chunks in a bounded buffer; validates per chunk:
- `artifact_sha256` identical across all chunks and matching the Execute
  reference — mismatch fails closed;
- `chunk_index` strictly sequential from 0, `total_chunks` consistent and
  bounded (`<= ceil(MAX_WASM_ARTIFACT_BYTES / chunk_size)`);
- cumulative decoded bytes never exceed `MAX_WASM_ARTIFACT_BYTES` —
  checked before extending the buffer;
- after the last chunk: SHA-256 of the assembled bytes must equal the
  declared hash — verified before compile, fail-closed.

Execute processing compiles the assembled artifact exactly as today.

**Why this option**: preserves the single framing layer and all existing
per-frame bounds; chunks are host→worker only, so no sequencing interaction
with worker→host invocation frames (chunks precede Execute; invocations
only exist during execution); failure semantics reuse existing frame
validation closure.

### Option 2 — side-channel raw byte stream before framed I/O

Length-prefixed raw artifact written before session frames begin. Rejected:
breaks the uniform frame boundary, complicates the readiness/Hello ordering
contract, and makes the pre-transfer evidence harder to reason about — the
raw stream would bypass per-frame validation.

### Option 3 — kernel object passing (memfd/fd passing)

Linux-only, cross-platform complexity, and the fd would need transfer at
spawn time — before the assessment boundary, weakening requirement 3's
clean story. Rejected.

## Open questions for review

1. **Chunk sizing**: fixed 128 KiB raw per chunk keeps frames comfortably
   under the IPC ceiling (worst case ~86 chunks for 16 MiB — acceptable
   for a one-shot transfer bounded by the 10 s execution deadline?).
   Alternative: derive chunk size from the frame budget dynamically.
   Note: a full 16 MiB transfer at typical pipe throughput is
   sub-second-to-few-seconds; the deadline analysis should be explicit in
   review.
2. **Where chunking orchestration lives**: inside `execute_until` (protocol
   transparent to callers — caller passes artifact bytes, session chunks
   when needed) vs. in the supervisor's catalog/fixture adapters. Recommendation:
   inside the WorkerSession execute path, because only there are transport
   writes and deadline enforcement unified; the caller-facing payload keeps
   a logical `artifact_base64` field and the session performs the split.
   This keeps both the fixture adapter and the future catalog path free of
   transfer mechanics.
3. **Execute payload schema**: `artifact_base64` (inline, small artifacts)
   vs `artifact_ref: { sha256, chunked: true }` — support both or migrate
   everything to chunked? Recommendation: keep inline for artifacts under
   the frame ceiling (no regression in frame count/latency for the common
   case) and chunked above it; worker rejects mixed/conflicting fields.
4. **Rollback/interop**: the worker binary and supervisor ship together, so
   no cross-version negotiation is needed beyond `PROTOCOL_VERSION` bump —
   confirm reviewers agree no graceful degradation is required.

## Non-vacuous proof plan (implementation PR)

- Positive: multi-chunk artifact (e.g. ~1 MiB real wasm or padded fixture)
  assembles, hash-verifies, compiles, and executes with correct results on
  the real Linux process-backed path.
- Hash mismatch injected mid-transfer: worker fails closed before compile;
  no execution; termination+reap verified.
- Truncated transfer (missing final chunk): no compile; session closes
  bounded; teardown complete.
- Reordered/duplicated chunk index: rejected fail-closed at the violating
  frame.
- Oversize declaration (`total_chunks` or cumulative bytes beyond ceiling):
  rejected before allocation beyond budget.
- Inline path regression: small artifacts still execute inline with zero
  chunk frames.
- Deadline: stalled-chunk transfer surfaces bounded timeout, never hangs.
