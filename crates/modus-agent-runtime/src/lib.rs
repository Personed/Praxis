//! Pure, deterministic building blocks of the Modus agent runtime.
//!
//! The live runtime (`apps/desktop/src/main/agent/pi-sdk-runtime.ts`) still runs
//! inside the Node sidecar because the pi SDK agent loop, its in-memory queues
//! and every pending permission/question promise live there. This crate holds
//! the state machines the runtime depends on that have no Node coupling, ported
//! with exact parity (checked against TypeScript through shared fixtures), so a
//! Rust-owned runtime plugin can consume them once the pi agent loop runs behind
//! a worker protocol:
//!
//! - [`compaction_policy`]: model-specific context windows, reserves and
//!   compaction thresholds (`harness/compaction/compaction-policy.ts`).
//! - [`compaction_preservation`]: structured task-state and evidence filtering/
//!   rendering for compaction summaries (`harness/compaction/*-preservation.ts`).
//! - [`context_engine`]: uncertainty-reducing context scoring and bounded
//!   selection (`harness/context-engine.ts`).
//! - [`turn_token_budget`]: aggregated per-turn token/category estimation and
//!   bounded memory headroom (`turn-token-budget.ts`).
//! - [`compaction_pruner`]: duplicate read-only tool-result replacement and
//!   structural prune candidate selection (`harness/compaction/compaction-pruner.ts`).
//! - [`event_normalizer`]: pi `AgentSessionEvent` -> Modus `AgentEvent` mapping,
//!   including synthesized message ids (`pi-event-normalizer.ts`).
//! - [`turn_model`]: which model a user turn runs on and the `agent:prompt`
//!   payload -> runtime input mapping (`user-turn-model.ts`).
//! - [`tool_filter`]: grow-only turn tool exposure, local-filter selection and
//!   exposed-but-disallowed refusal text (`pi-sdk-runtime.ts` helpers).
//! - [`shell_command`]: bash/terminal shell-command risk classification
//!   (`agent/tools/registry.ts`).
//! - [`tool_registry`]: profile activation, capability derivation and selector
//!   matching (`agent/tools/registry.ts`).
//! - [`active_tool_resolution`]: deterministic combination of profile tools,
//!   subagent selectors/limits, MCP allowlists, goal state and RERANK-03 state
//!   (`active-tool-resolution.ts`).
//! - [`prompt_queue`]: pi-independent queued prompt identity, ordering and
//!   state transitions (`prompt-queue-ledger.ts`).
//! - [`orphan_reconciliation`]: pure gates for closing interrupted durable runs
//!   and settling crashed sessions idle (`orphan-reconciliation.ts`).
//! - [`turn_lane`]: immediate/start/wait admission and lane counter lifecycle
//!   transitions for the per-session prompt lane (`turn-lane.ts`).
//! - [`run_cancellation`]: cancellation state interpretation, abort cleanup and
//!   terminal idle/failure decisions (`run-cancellation.ts`).
//! - [`turn_activity`]: lazy active-turn scans and ordered compaction admission
//!   gates (`turn-activity.ts`).
//! - [`turn_boundary`]: streaming-run admission, preflight reservation, abort
//!   ownership, continuation and intent-gate ownership (`turn-boundary.ts`).
//! - [`turn_continuation`]: post-prompt threshold-compaction and first bounded
//!   QA/todo continuation gates (`turn-continuation.ts`).
//! - [`plan_build_admission`]: retry-aware PlanBuild busy admission
//!   (`plan-build-admission.ts`).
//! - [`plan_build_finalization`]: completed-run diff attribution for the
//!   PlanBuild `built`/`not_built` transition (`plan-build-finalization.ts`).
//! - [`conversation_suggestions`]: visible transcript reconstruction,
//!   suggestion prompt composition and model-output validation
//!   (`conversation-suggestions.ts`).
//! - [`run_finalization`]: exclusive-start failure resolution, cancellation
//!   cleanup ownership, initial turn-terminal outcome classification and
//!   terminal run response metadata composition (`run-finalization.ts`).
//! - [`stream_event_projection`]: pi/child event projection, context usage,
//!   assistant terminal errors and XML-ish context escaping
//!   (`stream-event-projection.ts`).
//! - [`subagent_prompt`]: model-facing subagent prompt composition
//!   (`subagent-prompt.ts`).
//! - [`intent_turn`]: previous user/assistant turn extraction for the intent
//!   gate (`intent-turn.ts`).
//! - [`reverse_runtime`]: serializable request/result/event contracts for the
//!   Node-owned runtime primitives (`create/prompt/abort/dispose/listRuns`,
//!   `turnSettled/questionPending`) that a Rust conductor will consume later.
//! - [`runtime_support`]: JavaScript-`Map` tool dedupe and bounded continuation
//!   prompt formatting (`tool-dedupe.ts`, `runtime-qa-helper.ts`).
//! - [`repeat_guards`]: repeat-tool, hypothesis-loop, and failure-loop
//!   mitigation decisions (`harness/guards/repeat-*.ts`).
//! - [`required_checks`]: affirmative/prohibited check directives and
//!   plan-linked required-check composition (`harness/required-checks.ts`,
//!   `runtime-qa-helper.ts`).
//! - [`rule_scoping`]: Cursor/AGENTS rule glob, intelligent-description, and
//!   frontmatter decisions (`rules/rules-service.ts`).
//! - [`runtime_session_support`]: workspace path normalization and thinking-
//!   budget object mutation (`runtime-session-support.ts`).
//! - [`task_state`]: tool-capability and browser-tab-action evidence-invalidation
//!   decisions (`harness/task-state.ts`).
//! - [`tool_result_spill`]: byte/line spill admission and bounded spill-preview
//!   decisions (`harness/tools/tool-result-policy.ts`, `tool-result-preview.ts`).
//! - [`runtime_lifecycle_support`]: ownership-checked removal of run output
//!   trackers (`runtime-lifecycle-support.ts`).
//! - [`plan_evidence`]: linked acceptance-criterion projection from harness QA
//!   evidence (`runtime-qa-helper.ts`).
//! - [`trusted_package_scripts`]: trusted `package.json` metadata projection
//!   (`runtime-qa-helper.ts`).
//! - [`qa_readonly_inspection`]: conservative read-only shell inspection recognition
//!   (`harness/qa-evidence.ts`).
//! - [`qa_output_metadata`]: bash/terminal output capture and zero/skipped/positive
//!   test-count metadata decisions (`harness/qa-evidence.ts`).
//! - [`project_model_impact`]: revision-scoped blast-radius/confidence impact
//!   estimation (`harness/project-model.ts`).
//! - [`qa_revision_binding`]: workspace-revision invalidation of passing QA
//!   evidence (`harness/qa-evidence.ts`).
//! - [`delivery_completion`]: formal delivery acceptance and bounded todo
//!   continuation decisions (`harness/delivery-acceptance.ts`,
//!   `harness/todo-continuation.ts`).
//! - [`session_title`]: generated-title replacement and first-prompt title
//!   derivation (`session-title.ts`).
//! - [`oracle_findings`]: untrusted Oracle digest sanitization, byte capping
//!   and envelope projection (`harness/oracle-findings.ts`).
//!
//! Values use the JSON wire form of the TypeScript objects: a property the
//! TypeScript code leaves `undefined` is absent, and non-finite numbers are
//! `null`, exactly as they reach the renderer through IPC.

pub mod active_tool_resolution;
pub mod assistant_output;
pub mod compaction_policy;
pub mod compaction_preservation;
pub mod compaction_pruner;
pub mod context_engine;
pub mod conversation_suggestions;
pub mod delivery_completion;
pub mod event_normalizer;
pub mod intent_turn;
pub mod js;
pub mod oracle_findings;
pub mod orphan_reconciliation;
pub mod plan_build_admission;
pub mod plan_build_finalization;
pub mod plan_evidence;
pub mod project_memory_hints;
pub mod project_model_impact;
pub mod prompt_queue;
pub mod qa_aborted_projection;
pub mod qa_output_metadata;
pub mod qa_readonly_inspection;
pub mod qa_revision_binding;
pub mod qa_scope;
pub mod repeat_guards;
pub mod required_checks;
pub mod reverse_runtime;
pub mod rule_scoping;
pub mod run_cancellation;
pub mod run_finalization;
pub mod runtime_lifecycle_support;
pub mod runtime_session_support;
pub mod runtime_support;
pub mod session_title;
pub mod shell_command;
pub mod stream_event_projection;
pub mod subagent_admission;
pub mod subagent_prompt;
pub mod task_state;
pub mod tool_filter;
pub mod tool_registry;
pub mod tool_result_spill;
pub mod trusted_package_scripts;
pub mod turn_activity;
pub mod turn_boundary;
pub mod turn_continuation;
pub mod turn_lane;
pub mod turn_model;
pub mod turn_token_budget;
pub mod web_fetch_policy;
