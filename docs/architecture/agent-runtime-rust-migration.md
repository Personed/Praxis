# Agent runtime: Rust migration blockers and plan

Scope: `apps/desktop/src/main/agent/pi-sdk-runtime.ts` (`PiSdkRuntime`) and what
it owns. `agent:branch-state`, `model:*`, automation, MCP, process and terminal
channels are tracked separately.

## Why the agent IPC channels cannot move yet

Every remaining agent channel (`agent:prompt`, `agent:abort`, `agent:compact`,
`agent:set-model`, `agent:cycle-model`, `agent:queue-list`, `agent:queue-remove`,
`agent:ensure`, `agent:create`, `agent:move`, `agent:release-runtime`,
`agent:delete`, `agent:archive`, `agent:start-plan-build`, `agent:rollback`,
permission/question resolution) reads or mutates in-memory state that only
exists in the Node sidecar:

| State | Owner | Coupling |
| --- | --- | --- |
| pi `AgentSession` per chat (agent loop, provider streams, transcript JSONL) | pi SDK (TypeScript) | `PiSdkRuntime.sessions`; created by `createAgentSession`, driven by `prompt`/`steer`/`followUp`/`abort`/`compact`/`setModel` |
| Prompt queue ledger | `PromptQueue` | patches `agent.steer`/`agent.followUp` and splices pi's private `steeringQueue`/`followUpQueue` by object identity |
| Turn serialization | `turnLanes`, `preflightReservations`, `resumePromises`, `cancellingRuns`, `pendingIntentGates` | promise chains awaited across prompt/abort/compact/move/dispose |
| Pending permission/question requests | `permission-broker`, `question-broker` | the pi `tool_call` extension hook `await`s a promise that `permission:resolve`/`question:resolve` settles |
| Harness hooks | repeat guard, spill, compaction pruning, adaptive controller, task state | pi extension callbacks (`tool_call`, `tool_result`, `context`, `before_agent_start`) run synchronously inside the pi loop |
| Event stream | `session.subscribe` -> `createPiEventNormalizer` -> tool-delta throttle / hidden tool filter / run tracker -> `emitToWindow` + `agent-event-store` | event order is the pi callback order; persistence and renderer emission happen in the same tick |
| Subagents, background children, REA workers | `parentSessionByChild`, `backgroundChildTasks`, `reaGenerations` | spawn/abort/dispose trees across sessions |

Routing any of these channels to Rust while pi stays in Node would either split
that state between two processes or proxy every call straight back to the
sidecar (no ownership change, extra hop, new ordering races).

## What is Rust now

`crates/modus-agent-runtime` (pure, unrouted, parity-tested against the
TypeScript implementation through shared fixtures):

- `event_normalizer::PiEventNormalizer`: pi `AgentSessionEvent` -> Modus
  `AgentEvent` (`pi-event-normalizer.ts`), including fallback message ids,
  `tool.ended` result flags, compaction summary preview (UTF-16 lengths) and
  retry deadlines.
- `turn_model`: `resolveTurnModel`, `resolveExplicitTurnModel`,
  `resolveAgentTurnModel` and `userTurnPromptInput` (`user-turn-model.ts`).
- `tool_filter`: grow-only turn tool exposure, RERANK-03 filtered exposure
  and exposed-but-disallowed refusal text (`turn-tool-exposure.ts`).
- `shell_command`: bash/`terminal_run` risk classification (`agent/tools/registry.ts`),
  including the exact legacy regular-expression boundary behavior.
- `tool_registry`: profile activation, capability derivation, read-only safety
  and selector matching (`agent/tools/registry.ts`).
- `active_tool_resolution`: deterministic combination of profile tools, subagent
  selectors/limits, MCP allowlists, goal state and RERANK-03 state
  (`active-tool-resolution.ts`).
- `prompt_queue`: pi-independent queued prompt identity, visible ordering,
  capture/consume/reconcile state transitions and snapshot notifications
  (`prompt-queue-ledger.ts`). pi's private queue arrays, object identity and
  async turn serialization remain host operations in `prompt-queue.ts`.
- `orphan_reconciliation`: PlanBuild/preflight/streaming gates for closing
  interrupted durable runs and the final no-open-boundary check before settling
  a crashed session idle (`orphan-reconciliation.ts`).
- `turn_lane`: immediate/start/wait admission decisions and lane counter
  lifecycle transitions for the per-session prompt lane, including streaming
  steer/follow-up joins, output trackers, waiting lanes, holders, exclusive
  starts and preflight reservations (`turn-lane.ts`).
- `run_cancellation`: cancellation state interpretation (including lazy
  persisted reads), abort cleanup, missing/cancelled/failed turn failure
  resolution, and terminal idle preservation (`run-cancellation.ts`).
- `turn_activity`: lazy active-turn scanning, ordered compaction admission
  gates, and Project Memory completion gating (`turn-activity.ts`).
- `turn_boundary`: preflight reservation, streaming-run admission, post-abort
  ownership, harness continuation stopping, and intent-gate ownership
  (`turn-boundary.ts`).
- `turn_continuation`: post-prompt threshold-compaction retry gates and first
  bounded QA/to-do continuation admission/reason composition
  (`turn-continuation.ts`).
- `plan_build_admission`: retry-aware PlanBuild start/busy admission
  (`plan-build-admission.ts`).
- `plan_build_finalization`: completed-run diff attribution for the PlanBuild
  `built`/`not_built` transition, including platform-aware normalized path
  intersection (`plan-build-finalization.ts`).
- `run_finalization`: exclusive-start failure resolution, cancellation cleanup
  ownership, initial turn-terminal outcome classification (`cancelled`, inactive
  rows, assistant/model error, completion candidate, missing output), terminal
  run response metadata composition, delivery-uncertainty adjustment and exact
  `run.completed`/`run.failed`/`run.cancelled` and terminal companion
  `runtime.error` payload composition, post-restore QA re-emission gating and
  lazy turn-end checkpoint capture admission (`run-finalization.ts`).
- `stream_event_projection`: prompt image mapping, pi/child event projection,
  context usage publication, assistant terminal errors, subagent busy/persist
  gates and XML-ish context escaping (`stream-event-projection.ts`).
- `subagent_prompt`: model-facing subagent prompt composition with JavaScript
  trim semantics (`subagent-prompt.ts`).
- `intent_turn`: previous raw user prompt and newest assistant text extraction
  for the intent gate (`intent-turn.ts`).
- `runtime_support`: JavaScript-`Map` custom-tool dedupe and bounded QA/to-do
  continuation prompt formatting (`tool-dedupe.ts`, `runtime-qa-helper.ts`).
- `required_checks`: affirmative/prohibited check directive parsing, final
  directive precedence, citation scrubbing, and plan-linked required-check
  composition (`harness/required-checks.ts`, `runtime-qa-helper.ts`).
- `runtime_session_support`: workspace path normalization for changed-file
  comparison and exact thinking-budget object mutation
  (`runtime-session-support.ts`).
- `runtime_lifecycle_support`: ownership-checked removal of run output
  trackers (`runtime-lifecycle-support.ts`).
- `plan_evidence`: linked acceptance-criterion evidence projection from
  harness QA (`runtime-qa-helper.ts`).
- `trusted_package_scripts`: trusted `package.json` script/workspace metadata
  projection (`runtime-qa-helper.ts`).
- `assistant_output`: newest assistant output projection across paginated raw
  events (`assistant-output.ts`).
- `qa_aborted_projection`: synthetic failed tool-end projection for interrupted
  QA checks (`runtime-qa-helper.ts`).
- `project_memory_hints`: context path/symbol hint extraction with explicit
  posix/win32 host path semantics (`project-memory-hints.ts`).
- `qa_scope`: evidence path sanitization/deduplication and changed-path coverage
  (`harness/qa-scope.ts`).
- `js`: JavaScript value semantics these need (`String()`, `Number#toString`,
  `JSON.stringify(v, null, 2)` incl. array-index key order, ECMAScript
  whitespace, truthiness).

## Ordered migration plan

1. **Pure runtime state machines (this crate).** Next candidates: promise-bearing lane/serialization mechanics
   and the remaining post-classification finalization/event-order composition
   (QA/checkpoint/change-summary ordering and terminal emission ownership).
2. **pi agent worker protocol.** Run pi `AgentSession`s in a dedicated Node
   worker behind `plugin-execution-protocol` messages: commands (`prompt`,
   `steer`, `followUp`, `abort`, `compact`, `setModel`, `clearQueue`,
   `dispose`) in, raw pi events and extension hook requests out. Hooks become
   request/response messages answered by the host.
3. **Rust runtime host owns orchestration state.** Move turn lanes, run
   lifecycle (`agent_runs` writes), the prompt queue ledger, the event pipeline
   (normalize -> throttle/filter -> persist -> emit) and the permission/question
   brokers to a Rust `agent-runtime` plugin consuming the worker stream. Route
   `agent:queue-*`, `permission:resolve`, `question:resolve` together with the
   brokers.
4. **Route session lifecycle and turn channels** (`agent:prompt`, `abort`,
   `compact`, `set-model`, `cycle-model`, `ensure`, `create`, `move`,
   `release-runtime`, `delete`, `archive`) once 3 holds all their state.
5. **Port harness hooks** (repeat guard, spill, compaction pruning, adaptive
   controller, QA) one at a time from TypeScript hook handlers to Rust handlers
   of the worker hook messages.
6. **Replace the pi worker** with a Rust agent loop/provider layer only after
   1-5, keeping the worker protocol as the seam.
