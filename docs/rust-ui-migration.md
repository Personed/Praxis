# Rust UI Migration Plan — Renderer and UI Plugins

Date: 2026-11-29
Scope: the React renderer (`apps/desktop/src/renderer`) and its migration path into Rust-native UI contribution plugins. This is the renderer-side complement to `docs/tauri-migration.md`; service plugins, IPC, capabilities, `src-tauri`, `src/main`, and `src/sidecar` remain owned by the backend migration track.

## Current renderer inventory

The renderer has about 445 TypeScript/TSX files. Its largest migration domains are:

| Domain | Approx. files | Migration notes |
| --- | ---: | --- |
| `features/agent` | 95 | Conversation timeline, run state, activity, permissions, subagents; the highest-value UI plugin slice. |
| `components` | 73 | Shared design-system primitives; port after feature contracts are stable. |
| `features/settings` | 57 | Large but mostly forms/state; good independent vertical slice after shell services. |
| `lib` | 48 | Shared formatting, motion, theme, model and UI utilities; move pure logic first. |
| `features/composer` | 33 | Prompt input, mentions, slash commands, queue and model selectors; depends on design-system primitives. |
| smaller feature slices | 139 | Plan, preview, agents, groups, files, diff, process, update, browser, inspector, git, automations, projects, terminal. |

## Division of migration work

Two parallel tracks avoid overlapping edits:

- **Backend/Rust track** (session `devin-0fa543b137a2430a87b469b157d3694d`): `apps/desktop/src-tauri/**`, `apps/desktop/src/main/**`, `apps/desktop/src/sidecar/**`, IPC/capability contracts, and production service plugins.
- **Renderer/UI track** (this session): `apps/desktop/src/renderer/**` except `renderer/src/tauri/ws-transport*` while PR #374 is open, shared UI primitives, the React→Dioxus inventory, and this plan.

`docs/tauri-migration.md` is temporarily backend-owned while PR #374 is open; renderer-specific detail lives here to avoid conflicting edits.

## Migration order for the renderer

1. **Stabilize component contracts in React.** New UI pieces should be self-contained, controlled by props, free of Electron imports, and localizable. This keeps them mechanically portable.
2. **Extract pure UI logic.** Move formatting, state reduction, timeline projection, keyboard/menus, and model-selection logic into renderer-local pure modules that can be ported or reused without depending on React runtime details.
3. **Define UI contribution plugin boundaries.** Each feature plugin owns its manifest, capability requirements, commands/events it consumes, and the UI regions it contributes to. Candidate first plugins:
   - `ui.run-card`: run/activity status visualization and controls.
   - `ui.prompt-suggestions`: prompt/follow-up suggestion chips.
   - `ui.activity-timeline`: execution history projection.
   - `ui.composer`: prompt input and mention/slash-menu contributions.
4. **Port leaf primitives to Dioxus first.** Start with stateless/low-state components (`CopyButton`, `ToolbarButton`, `Tooltip`, `Panel`, `Surface`, `SelectControl`) and design tokens. Keep visual output byte-equivalent screenshots where practical.
5. **Port vertical feature slices.** Use `ui.run-card` + activity projection as the first end-to-end feature because it exercises events, timers, permissions, cancellation, reduced motion, localization, and theme tokens without depending on the full composer.
6. **Port composer and settings later.** They are large, state-heavy, and depend on many primitives; porting them early would block the migration on the hardest surfaces.
7. **Remove the React renderer only after parity.** The React app remains the compatibility implementation until Dioxus plugins pass contract, accessibility, localization, theme, screenshot, and performance checks.


## Rust UI kit scaffold

`crates/modus-ui-kit` is the first Rust-native renderer crate. It uses the stable Dioxus 0.7 series and starts with leaf primitives whose React contracts are already small and controlled: `Surface`, `PanelHeader`, `ToolbarButton`, and static `EmptyStateContent`. The crate deliberately does not own clipboard access, tooltips, motion runtime, IPC, or host state; those are plugin/runtime concerns and must remain outside reusable visual primitives.

The initial integration boundary is intentionally additive: no React surface is replaced and no `src-tauri` shell capability is claimed yet. SSR regression tests in the crate pin the semantic HTML/classes/data attributes before a UI contribution plugin mounts these components. Shell integration should be serialized with the backend track because `src-tauri/src/lib.rs` and existing service plugins are backend-owned hot paths.

## Added UI primitives

Two external React components were added under `apps/desktop/src/renderer/src/components/ui/`:

- `run-card.tsx`: self-contained animated run card. It is intentionally renderer-only and controlled through props, so a future Rust `run` plugin can drive it through explicit status/step/elapsed/permission state. It is mounted read-only in the Activity panel while concrete work items are running; pause/resume controls stay hidden until those actions exist as stable backend contracts.
- `ai-suggestions.tsx`: animated prompt suggestion chips, adapted to the existing `motion/react` package and local `cn` helper. It is mounted in the home composer empty state and inserts the selected prompt into the controlled draft.

No `framer-motion` dependency was added; the repository already standardizes on `motion/react`.

## Extracted pure UI models

- `features/composer/composerTokens.tsx`: the icon kind, label, detail, and design accent metadata for context and skill tokens now have Rust models validated against `composer-tokens.cases.json`; asset resolution remains a host concern.
- `features/composer/modelChipStyle.ts`: shared model-chip class constants are available to Rust UI plugins through `model_chip_class`, validated against `model-chip-style.cases.json`.
- `shared/color-palette.ts`: the Paper/Graphite/Coral scales and the new-look semantic color assignments are available to Rust UI plugins through `color_palette_hex`, validated against `color-palette.cases.json`.
- `components/ui/SelectControl.tsx`: option encoding, empty-value sentinel handling, flattened group lookup, selected-value normalization, and display-label fallback now have Rust contracts validated against `select-control.cases.json`; popup positioning, keyboard interaction, and portal rendering remain host concerns.
- `features/home/asciiField.ts`: the Home backdrop model (Paper/Graphite/Coral scale and dark/light palettes, glyph ramp, `LIGHT_CUTOFF`/`RIPPLE_LIFE`/`DEFAULT_HORIZON`, `clamp01`/`smoothstep`, the `hash2` integer hash with JavaScript `ToInt32`/`Math.imul`/`>>>` semantics, value noise, `#rgb`/`#rrggbb` parsing, sRGB↔Oklab and Oklab colour ramps, `horizonLight` including intro/aspect/softness/flow/seed, `glyphIndex` density/flicker/cutoff, `scrambledGlyph`, and pointer `trailStrength`/click `rippleStrength`) is `modus_ui_contracts::home_ascii`, validated against `apps/desktop/ui-contracts/agent/home-ascii.cases.json` alongside the TypeScript renderer. Hashes, glyph indices and sRGB channels match exactly; other floats compare within the fixture's `floatTolerance` (1e-12) because V8 and Rust libm may round `exp`/`sin`/`cbrt`/`pow`/`hypot` differently. Rust types: `Rgb = [u8; 3]`, `glyph_index` returns `Option<usize>` (TypeScript `-1` is `None`), cell coordinates/ticks/frames are `i32`, seeds stay JavaScript numbers (`f64`, coerced with `ToInt32` when hashed); NaN light or Oklab input yields an empty cell / black instead of NaN, and a NaN or over-limit ramp length yields an empty ramp. Host-bound: `HomeAsciiBackdrop.tsx` keeps the canvas, device-pixel sizing, font metrics, the rAF loop and intro timing, `prefers-reduced-motion`, pointer trail capture/decay, click ripple lifetimes and theme detection; a Rust Home plugin would only call this model per cell and own drawing itself.
- `lib/formatClock.ts`: portable clock body, local-midnight bucketing, explicit IANA time-zone input, locale/system-hour-cycle formatting, and regional month/day/weekday output now have Rust contracts validated against `format-clock.cases.json`; reading the app language and detecting the host clock remain host concerns.
- `features/composer/mentionMenuModel.ts`: pure parsing, row projection, pagination, and cyclic keyboard navigation for the composer `@` menu. React still owns workspace search, focus, and event delivery; `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/composer/mention-menu.cases.json` alongside the TypeScript renderer.
- `features/composer/slashMenuModel.ts`: pure slash-token parsing plus filtering/order projection for actions, workspace skills, and built-in commands. It keeps host-specific action rendering out of the model so Rust can reuse the same ordering and filtering semantics; `modus-ui-contracts` validates this projection against `apps/desktop/ui-contracts/composer/slash-menu.cases.json` alongside the TypeScript renderer.
- `features/composer/composerKeyboardModel.ts`: pure keyboard decision machine for mode cycling, menu navigation/selection, token removal, cancellation, abort, and send/steer priority. React only maps the returned action to editor and host side effects.
- `crates/modus-ui-contracts`: Rust ports of renderer UI logic. It implements the composer keyboard decision machine and validates it against `apps/desktop/ui-contracts/composer/keyboard.cases.json`, plus the composer context-item identity key contract validated against `apps/desktop/ui-contracts/composer/context-item-key.cases.json`; both versioned fixtures also run in TypeScript renderer tests.
- `features/composer/composerSubmissionModel.ts`: pure submission payload construction, provider-safe fallback text, and accepted-draft/context snapshot rules. React still owns asynchronous delivery and editor focus; `modus-ui-contracts` validates payload construction against `apps/desktop/ui-contracts/composer/submission.cases.json` alongside the TypeScript renderer.
- `features/agent/runCardProjection.ts`: pure read-only projection of the active timeline fold into RunCard steps, including tool display metadata, current-step selection, nested activity flattening, and elapsed-time derivation. `modus-ui-contracts` validates this projection against `apps/desktop/ui-contracts/agent/run-card.cases.json` alongside the TypeScript renderer.

- `features/agents/agentDialogModel.ts`: pure agent-dialog validation and profile-generation gating, including unique-name/model availability rules and IPC-equivalent English validation messages. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agents/agent-dialog.cases.json` alongside the TypeScript renderer.
- `features/agent/runState.ts`: authoritative session-run status extraction and composer running/lock rule, including retry payload preservation and abort/pending-prompt precedence. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/run-state.cases.json` alongside the TypeScript renderer.

- `features/agent/runStage.ts`: live run-stage derivation from newest-first agent events, including tool/MCP detail selection, basename clipping, parallel-tool completion and post-tool thinking fallback. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/run-stage.cases.json` alongside the TypeScript renderer.

- `features/agent/normalizeMathDelimiters.ts`: markdown math-fence normalization from LaTeX delimiters to `$…$`/`$$…$$`, preserving fenced code blocks literally. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/math-delimiters.cases.json` alongside the TypeScript renderer.

- `features/agent/permissionRequests.ts` and `features/agent/questionRequests.ts`: newest-pending permission/question derivation from event streams, including resolution finality, repeated-id reinsertion and run lifecycle clearing. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/request-tracking.cases.json` alongside the TypeScript renderer.

- `features/agent/subagentUi.ts`: subagent live/working status rules, deterministic color derivation, and lower-row activity phrasing including MCP namespace stripping. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/subagent-ui.cases.json` alongside the TypeScript renderer.

- `features/agent/searchResultPath.ts`: workspace-safe grep/find result target resolution, POSIX/Windows/UNC normalization, case-comparison rules, and inside/outside classification. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/search-result-path.cases.json` alongside the TypeScript renderer.

- `features/agent/workspaceFileLinks.ts`: workspace file href recognition, file/Windows path normalization with line-citation stripping, and Modus sentinel href serialization/parsing including URI component and query semantics. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/workspace-file-links.cases.json` alongside the TypeScript renderer.

- `features/agent/timelinePresentation.ts`: split of runtime blocks into durable transcript versus Activity, including extraction of nested user prompts and summary-only duplication of successful visual tools. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/timeline-presentation.cases.json` alongside the TypeScript renderer.

- `features/agents/agentAvatarModel.ts`: deterministic avatar derivation, BoopFace presentation (fill, eye color, head roundness per persisted shape), face profiles (signature expression, eye style, idle gaze, auto-sleep per persisted face), picker-seed drawn face, archived/activity state projection, and member fallback/seed selection. The `<boop-face>` element lifecycle (`boopFaceAdapter.ts`) remains a host rendering concern. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agents/agent-avatar.cases.json` alongside the TypeScript renderer.

- `features/agent/runMetadata.ts` plus `lib/tokenUsage.ts`: provider token/model metadata parsing, catalog-aware run labels, footer visibility, duration formatting, and JavaScript-compatible compact token magnitudes including `toFixed` tie behavior. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/run-metadata.cases.json` alongside the TypeScript renderer.

- `lib/subagentPrompt.ts`: removal of the internal `<subagent_definition>` wrapper and extraction of the visible `<task>` copy, including unclosed-wrapper and malformed-closing-tag behavior. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/subagent-prompt.cases.json` alongside the TypeScript renderer.
- `shared/agent-avatar-seeds.ts`: avatar eye-set hashing, deterministic copy-seed selection with injected randomness, face lookup, seed normalization/validation, and truthy seed fallback. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agents/agent-avatar-seeds.cases.json` alongside the TypeScript renderer.

- `features/agent/agentEventHub.ts`: session activity reduction from run/permission/question events, durable snapshot restoration, activity relevance filtering, and snapshot merging. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/session-activity.cases.json` alongside the TypeScript renderer.

- `features/agent/searchResults.ts`: grep/find/web_search output parsing, search query labels, localized file-result metadata, and middle path truncation. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/search-results.cases.json` alongside the TypeScript renderer.

- `shared/context-chips.ts`: line-range labels and display-chip construction for file/folder/terminal/search/design/annotation/excerpt context items, dropping unknown persisted kinds. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/composer/context-chips.cases.json` alongside the TypeScript renderer.

- `features/agent/ConversationTimeline.tsx`: rail message previews, user/assistant rail entry projection, track sizing, hit-testing, and preview collision clamping. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/conversation-rail.cases.json` alongside the TypeScript renderer.

- `features/agent/Timeline.tsx`: render-key disambiguation, turn segmentation, consecutive work-activity grouping, run work folding, and blank-block visibility filtering. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/timeline-turns.cases.json` alongside the TypeScript renderer.

- `features/agent/Timeline.tsx` event-stream projection: `buildBlocks` (run lifecycle and token/model metadata, user/assistant messages with post-tool assistant segments, thoughts, tool calls and partial deltas, visual reuse by `visualId`, question and plan binding, to-do snapshots with in-flight `updating`, subagent rows, runtime/review/branch/checkpoint notices, compaction rows, ECMAScript `createdAt` parsing with ordinal fallback, run-source attachment with complete-snapshot loading/unavailable states, and subagent prompt normalization), `attachTurnActions`, `buildVisibleTimelineBlocks`, `latestTodosBlock`, and `pinnedTodosForRail`. `modus-ui-contracts` exposes these as `build_timeline_blocks`, `attach_turn_actions`, `build_visible_timeline_blocks`, `latest_todos_block`, and `pinned_todos_for_rail`, validated against `apps/desktop/ui-contracts/agent/timeline-blocks.cases.json` alongside the TypeScript renderer. Host-bound: the agent event subscription and paging that produce `AgentEventItem[]`, fetching the complete run-source snapshot (`RunSourcesSnapshot` request/loading/failure state), React memoization and rendering of the blocks, scroll/stick-to-bottom behavior, and user actions on blocks (copy, edit, retry, question submission, checkpoint restore).

- `lib/modelPickerModels.tsx`: Modus-model hiding, selectable model filtering, provider grouping/sorting, and unavailable saved-model preservation. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/model-picker.cases.json` alongside the TypeScript renderer.

- `features/agent/terminal/parseTerminal.ts`: terminal command fallback labels, framed/unframed output parsing, status extraction, truncation-marker stripping, and empty incremental-output normalization. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/terminal-output.cases.json` alongside the TypeScript renderer.

- `features/agent/TodosCard.tsx`: id-keyed to-do change detection across snapshots, ignoring pure reordering and preserving old/new statuses. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/todo-changes.cases.json` alongside the TypeScript renderer.

- `features/terminal/terminalResize.ts`: renderer-side terminal resize clamping now matches the IPC schema bounds and is validated in Rust against `terminal-resize.cases.json`.
- `lib/contextUsage.tsx`: percent clamping, authoritative context-fill fallback from tokens/window, and compact percent formatting. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/context-usage.cases.json` alongside the TypeScript renderer, and the compact ring primitive now has a Dioxus SSR counterpart in `modus-ui-kit`.
- `lib/codeHighlight.ts`: file-extension to Shiki language-id mapping used by inline diff rendering. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/code-language.cases.json` alongside the TypeScript renderer.
- `features/agent/ActivityGroup.tsx` and `components/ui/WorkStatusLine.tsx`: elapsed-time formatting for run rows and live work status, including clamping, minute remainder, tenths, and padding. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/elapsed-format.cases.json` alongside the TypeScript renderer.

- `features/agent/diff/computeInlineDiff.ts`: pure edit/write inline-diff projection, hunk grouping, line numbering, render caps, and tool target-path extraction. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/inline-diff.cases.json` alongside the TypeScript renderer.
- `features/agent/FileRefChip.tsx`: whitespace trimming and the lightweight file-reference gate for paths, bare filenames, and Windows separators. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/file-ref.cases.json` alongside the TypeScript renderer.
- `lib/cn.ts` and `lib/useWidthTier.ts`: class-name joining and width-tier breakpoint resolution for responsive chrome. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/layout-primitives.cases.json` alongside the TypeScript renderer.
- `features/agent/sessionScrollMemory.ts`: per-session scroll-position memory, including empty-id ignoring, negative clamping, and last-write-wins replacement. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/session-scroll-memory.cases.json` alongside the TypeScript renderer.
- `shared/group-errors.ts`: group/agents IPC error wire decoding, including known-code validation and Electron invocation-prefix stripping. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/group-errors.cases.json` alongside the TypeScript renderer.

- `features/groups/groupErrors.ts`: localized group error presentation, including catalog-backed known codes, catalog-missing code fallback, unknown wire-code raw messages, and Electron invocation-prefix stripping. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/group-error-messages.cases.json` alongside the TypeScript renderer; IPC construction and error throwing remain host/backend concerns.
- `features/preview/pdfRectExcerpt.ts`: rectangle overlap testing, drag-vector normalization, and minimum excerpt drag size. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/pdf-rect.cases.json` alongside the TypeScript renderer.
- `shared/agent-events.ts`: streamed event folding by authoritative stream key, optimistic echo replacement, cursor-overlap suppression, and older-page prepending. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/agent-events.cases.json` alongside the TypeScript renderer.
- `features/agent/useAutoScroll.ts`: stick-to-bottom geometry and follow/pin decisions. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/auto-scroll.cases.json` alongside the TypeScript renderer.
- `shared/agent-events.ts`: optimistic user prompt event construction, including attachment/skill/context propagation and derived context chips. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/optimistic-events.cases.json` alongside the TypeScript renderer.
- `features/agent/ChatPane.tsx`: pane model fallback, composer/prompt submit gates, and plan source projection. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/chat-submit.cases.json` alongside the TypeScript renderer.
- `features/agent/ChatPane.tsx`: empty chat composer draft construction, context item insertion/deduplication, and design annotation draft reduction. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/composer-draft.cases.json` alongside the TypeScript renderer.
- `features/agent/ChatPane.tsx`: design element draft reduction, including multi-element references, screenshots, inline parts, and duplicate suppression. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/design-element-draft.cases.json` alongside the TypeScript renderer.
- `features/agent/ChatPane.tsx`: design event to prompt input projection, including inline design labels, image attachment decoding, and fallback prompt copy. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/design-prompt.cases.json` alongside the TypeScript renderer.
- `features/agent/VisualToolCard.tsx` and `lib/resizeGesture.ts`: incomplete trailing tag trimming and resize gesture cursor/selection state transitions. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/misc-ui-state.cases.json` alongside the TypeScript renderer.
- `lib/motion.ts`: motion token resolution, reduced-motion target stripping, core presets, rail/queue/viewer/panel/timeline recipes, and CSS token mirrors. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/motion-recipes.cases.json` alongside the TypeScript renderer. Interactive `animatePanelWidth` orchestration remains host-bound and is not yet consumed by a Rust UI plugin.
- `features/agent/MarkdownMessage.tsx` streaming reveal indexing: UTF-16-safe proportional reveal advancement that never splits extended grapheme clusters. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/streaming-index.cases.json` alongside the TypeScript renderer; React animation scheduling and component rendering remain host-bound.
- `features/browser/browserBounds.ts` and the pure restore gates in `features/update/restoreUiState.ts`: browser-view bounds rounding/equality, empty-composer detection, restore-plan filtering, and untouched-navigation detection. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/panel-restore.cases.json` alongside the TypeScript renderer; snapshot byte trimming, generic draft merging, timers, and host persistence remain host-bound.

- `features/settings/provider-form-mapping.ts`: lossless key/value row reduction, JavaScript `Number`-compatible positive-integer and optional comma-grouped cost parsing, Claude/OpenAI/custom thinking-preset detection, new-row defaults, stored config → editable row mapping (`String(number)` text, `Object.entries` header order, compat truthiness, null/missing fallbacks), persisted thinking maps, row/provider protocol resolution, `CustomProviderModelInput` construction (omitted optionals, contextWindow/maxTokens, headers, OpenAI-completions thinking format, Anthropic switches), and provider-id slugs. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/provider-form.cases.json` alongside the TypeScript renderer, with row ids normalized. Host-bound: `crypto.randomUUID()` row ids (Rust takes a row-id generator) and localized error text (Rust returns the settings catalog key plus params); React form state stays in the renderer.

- `features/diff/changeScopes.ts` and `features/diff/fileTree.ts`: change-scope validation, status badge priority, path splitting, compact change-tree construction, and collapsed-row flattening. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/change-tree.cases.json` alongside the TypeScript renderer; the tree remains a projection contract and is not yet consumed by a Rust UI plugin.
- `lib/theme.ts`: theme-preference resolution, including system light/dark fallback and the `dark-plus` downgrade under the new look. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/theme.cases.json` alongside the TypeScript renderer; storage, media listeners, DOM attributes, and native synchronization remain host-bound.

- `features/settings/providerLogoRegistry.ts`: provider-logo key normalization, alias resolution, fallback initials, sRGB luminance, theme-safe fill remapping, and provider color selection. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/provider-logo.cases.json` alongside the TypeScript renderer; SVG loading and React rendering remain host-bound.

- `features/update/updateToastContent.ts`: update-toast visibility, copy, tone, progress, actions, dismissal, and restart-state projection. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/update-toast.cases.json` alongside the TypeScript renderer; update-service subscriptions, IPC actions, timers, and toast rendering remain host-bound.

- `features/plan/planState.ts`: legacy `PlanRef` default filling and reconciliation of stale persisted `building` state against live session work. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/plan-state.cases.json` alongside the TypeScript renderer; plan persistence and React rendering remain host-bound.

- `features/plan/PlanAcceptanceCriteria.tsx` criterion status projection: same-run evidence validation, contradiction priority, workspace-revision freshness, and required check evidence. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/criterion-evidence.cases.json` alongside the TypeScript renderer; evidence grouping and React rendering remain host-bound.

- `features/git/BranchSwitcher.tsx` branch menu projection: local/remote/worktree grouping, busy/current metadata, empty placeholders, and menu-value decoding. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/branch-menu.cases.json` alongside the TypeScript renderer; checkout IPC, menu interaction, and React rendering remain host-bound.

- `features/groups/memberLabels.ts`: duplicate-title detection, UTF-16-compatible short-id suffixes, punctuation stripping, and plain label text. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/member-labels.cases.json` alongside the TypeScript renderer; mention rendering and React room state remain host-bound.

- `features/groups/groupMentions.ts`: active `@` query detection with UTF-16 caret positions, punctuation-tolerant typed queries, duplicate-title suggestion insertion, suffixes, and prefix-first ranking. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/group-mentions.cases.json` alongside the TypeScript renderer; markdown splitting/linking and React interaction remain host-bound.

- `features/groups/groupMentions.ts` markdown projection: longest-first case-insensitive mention splitting, overlap handling, mention href encoding/recognition, Markdown label escaping, and code-span exclusion. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/markdown-mentions.cases.json` alongside the TypeScript renderer; rendered chips and message interaction remain host-bound.

- `features/settings/settingsNav.ts`: case-insensitive filtering with NFD diacritic folding and stable group projection including empty groups. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/settings-nav.cases.json` alongside the TypeScript renderer; settings window state and React navigation remain host-bound.

- Utility gates: live-files watch capability detection, width-stable PDF refit skipping, and enabled/thinking/standard provider-model grouping. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/utility-gates.cases.json` alongside the TypeScript renderer; localization callbacks, DOM measurement, and React hooks remain host-bound.

- Files panel model: path matching, watch reload/echo checks, dirty switch/reveal decisions, tree flatten/filter and viewer mode from `features/files/filesPanelModel.ts`, validated against `apps/desktop/ui-contracts/agent/files-panel.cases.json`; see [Files panel slice](#files-panel-slice).

- `features/composer/restoreQueued.ts`: queued prompt/image restoration into plain and rich composer drafts, including first-text-part merging, non-text prepending, attachment fallback names, and deterministic restored ids. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/restore-queued.cases.json` alongside the TypeScript renderer; wall-clock id generation and editor state remain host-bound.

- `modus-ui-kit` leaf expansion: `StreamingCaret` and `SendStopIcon` now have Dioxus SSR counterparts preserving caret activation, grid-slot crossfade state, reduced-motion classes, and Tabler-equivalent glyph geometry. Runtime busy state and composer integration remain host-bound.

- `lib/modelThinking.ts` and `lib/modelIdentity.ts`: exact model lookup, generated/explicit thinking-option projection, variant-first selected-option resolution, budget token labels, and product-facing model identity labels. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/model-thinking.cases.json` alongside the TypeScript renderer; locale-dependent `Intl` host behavior and React state remain host-bound.

- `shared/group-room-locale.ts` and `shared/i18n-catalog.ts`: locale normalization (`pt*`/`zh*`/English fallback), per-key localized catalog fallback, empty-string fallback, and `{name}` placeholder filling. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/i18n-catalog.cases.json` alongside the TypeScript shared modules; full localized catalog tables and React locale state remain host/shared data.

- `shared/group-room-locale.ts` group live-status copy: localized working/ready labels, waiting-for-agent copy, multi-agent working conjunctions, live phase/presence/activity to thinking-state mapping, badge ellipsis stripping, member-card action copy, model-chip copy, and localized model counts. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/group-i18n-labels.cases.json` alongside the TypeScript shared module; the full group room copy catalog and React presence subscriptions remain host/shared data.

- `modus-ui-kit` leaf expansion: `ModusLoadingMark`, `ModusLoadingFallback`, `CopyButton`, and `TaskCheck` now have Dioxus SSR counterparts preserving loading semantics, copied-state attributes, checkbox SVG structure, pop/reduced-motion state attributes, and sizing. Clipboard writes, copied timers, animation-end handling, and interactive task toggling remain host/plugin concerns.

- `features/preview/domExcerptChrome.ts`: platform shortcut selection, selection whitespace normalization, floating-widget viewport clamping, and page-marker locator projection. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/dom-excerpt-chrome.cases.json` alongside the TypeScript renderer; DOM selection ranges, event listeners, widget lifecycle, and context-item submission remain host-bound.

- `features/files/fileIcons.ts`: material-icon manifest selection, including exact basename/path mappings, Windows path normalization, longest extension suffixes, folder expanded/collapsed fallbacks, and SVG filename projection. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/material-icons.cases.json` alongside the TypeScript renderer; manifest generation and Vite SVG module URL resolution remain host-bound.

- `lib/useClipFade.ts`, `lib/useScrollFade.ts`, and `lib/uiDensity.ts`: one-pixel clipping/scroll-edge predicates and shared icon size/stroke ladders. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/scroll-fade.cases.json` alongside the TypeScript renderer; ResizeObserver wiring, scroll listeners, and DOM state remain host-bound.

- `features/sources/runSources.ts`: bounded UTF-8/URL scanning helpers, integration/tool classification, source-key projection, recursive argument-reference collection, and target-run source attribution/release lifecycle. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/run-source-helpers.cases.json` and `apps/desktop/ui-contracts/agent/run-source-collector.cases.json` alongside the TypeScript renderer; production event streaming and React source rendering remain host-bound.

- `shared/command-line.ts`, `shared/window-appearance.ts`, and `shared/appearance.ts`: shell-style command splitting/joining, host window material resolution, transparency preference inheritance, accessibility blocking, theme resolution, and glass material projection. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/appearance-command.cases.json` alongside the TypeScript shared modules; OS detection, native window application, and React appearance subscriptions remain host-bound.

- `shared/ui-language.ts` and `shared/plan-message.ts`: OS locale preference matching, explicit-language region preservation, canonical locale fallback, and approved-plan prompt construction. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/ui-language-plan.cases.json` alongside the TypeScript shared modules; persisted language state, DOM locale propagation, and plan IPC remain host-bound.

- `shared/approval.ts`: approval-mode metadata ordering, high/medium action risk, prompt decisions across approval modes, and approval-mode validation. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/approval-model.cases.json` alongside the TypeScript shared module; permission IPC and enforcement remain host/backend concerns.

- `shared/main-text.ts` and `shared/modus-text.ts`: native menu/dialog/notification catalog lookup, pt/zh locale selection with English fallback, placeholder filling, and legacy Modus model-unavailable copy. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/shared-text.cases.json` alongside the TypeScript shared modules; native menu construction and notification delivery remain host-bound.

- `shared/permission-summary.ts` and `shared/update-restore.ts`: browser/file/tool approval descriptions, exact edit diffs without model-written prose, and downloaded-update quit/restart detection. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/permission-update.cases.json` alongside the TypeScript shared modules; approval enforcement, update lifecycle, and native restart behavior remain host/backend concerns.

- `shared/shell-text.ts` and `shared/settings-text.ts`: complete embedded shell/settings copy catalogs for en/pt/zh shell text and en/pt settings text, per-key English fallback, placeholder interpolation, and settings plural selection/count merging. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/shell-settings-text.cases.json` alongside the TypeScript shared modules; the initial embedded tables are exact snapshots of the shared TypeScript catalogs, while native settings/shell rendering remains host-bound.

- `shared/group-capabilities.ts`, `shared/group-avatar-shapes.ts`, `shared/agent-templates.ts`, and `shared/agent-roles.ts`: canonical capability/task-kind normalization, collision-stable avatar shape allocation, embedded agent template data, role/template resolution, effective work-type derivation, custom-work detection, plain-language capability descriptions, and generated-agent fallback copy. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/agent-roles.cases.json` alongside the TypeScript shared modules; group persistence, routing, and room orchestration remain host/backend concerns.

- `shared/group-room-text.ts`, `shared/files-search-text.ts`, and the catalog helpers in `shared/group-room-locale.ts`: complete embedded group-room/files-search copy catalogs, locale selection, placeholder/plural merging, persisted English status-body matching, render-time localization, and legacy waiting-for-you detection. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/group-room-text.cases.json` alongside the TypeScript shared modules; `Intl` canonicalization/date formatting, persisted status writes, and room rendering remain host-bound.

- `shared/tools.ts`: embedded builtin/terminal/app/web/browser/subagent tool UI catalogs, profile membership projection, builtin/MCP/goal/render-kind metadata resolution, MCP server-prefix presentation, and shared group-member tool names. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/tool-catalog.cases.json` alongside the TypeScript shared module; tool execution, permission classification, MCP bridging, and timeline rendering remain host/backend concerns.

- `modus-ui-kit` leaf expansion: `WorkingText`, `ComposerRunningSweep`, `RevealOnMount`, `VortexMark`, `AgentPresenceDot`, initial-state `ThinkingStates`, and initial-state `WorkStatusLine` now have Dioxus SSR counterparts preserving mode/data attributes, static versus live reveal semantics, composer running chrome, generated dot-grid geometry, presence labels/colors, label-sizer geometry, status crossfade/disclosure markup, elapsed formatting, and reduced-motion CSS contracts. Motion playback, queued label swaps, disclosure toggling, live timers, Base UI coordination, and feature integration remain host/plugin concerns.

- `components/conversation/citation.tsx` and `components/ui/MenuRow.tsx`: citation link/static chips and menu row icon/label/danger/close metadata now have modular Dioxus SSR counterparts. Citation navigation, Base UI menu keyboard/highlight coordination, click side effects, and feature integration remain host/plugin concerns.

- `components/ui/run-card.tsx`: the controlled run card now has a modular Dioxus SSR counterpart, `RunCard`, plus the `ActivityRunCard` slot used by `ActivityTimeline`. It ports the controlled `buildView` derivation (`idle/running/paused/asking/finished/stopped`, controlled `ask` and per-step questions, `current` fallback to the running step, finished `result` and stopped `done of total` summaries, controls-off button suppression), logged step rows (`done/skipped/failed`, newest `maxRows`, duration text, accessible row names), labels, the 16 colour props, font/class/style, instance-scoped focus/sr-only CSS, the polite live region, and the header start/button callbacks (`on_start`, `on_pause`/`on_resume`/`on_stop` with the head step id, `on_allow`/`on_deny` with a step/question `RunCardPermission`, `on_review`, `on_rerun`). SSR emits the settled frame with `data-run-card`, `data-status`, `data-head-kind`, `data-buttons`, `data-step-id`/`data-step-state`, `data-action`/`data-variant`, and `data-motion="animated"` versus `data-motion="static"` (reduced motion, which also freezes the spinner at React's still 40° angle). The activity data is not re-projected: `RunCardActivityProjection::from_blocks` calls `modus_ui_contracts::project_activity_run_card` and only types its JSON output, checked against `apps/desktop/ui-contracts/agent/run-card.cases.json`. Host-bound limits: the rAF loop, springs, blur/opacity tweens, sheen, digit roll, spinner rotation and the delayed button reveal; the local elapsed counter when `elapsed` is omitted and durations React measures from first-seen step timestamps; `size: Fit` container scaling (ResizeObserver) and measured button label widths (SSR uses React's pre-measure fallbacks: scale 1 and `label.length * 6.2` units); IntersectionObserver/`visibilityState` pausing; `prefers-reduced-motion` detection (the host passes `reduced_motion`); the post-render `onStatusChange` effect; and the uncontrolled `autoPlay`/`loop` demo engine with its internal status transitions.

- `components/ui/c-message-3.tsx`, `components/ui/c-message-3-utils/{message,bubble}.tsx`, and `components/ui/ai-suggestions.tsx`: the controlled chat primitives now have modular Dioxus SSR counterparts in `modus-ui-kit`. `Message`/`MessageGroup`/`MessageAvatar`/`MessageContent`/`MessageHeader`/`MessageFooter` and `Bubble`/`BubbleGroup`/`BubbleContent`/`BubbleReactions` preserve the `data-slot`, `data-align` (`start`/`end`), `data-variant` (all seven `bubbleVariants` tones), and `data-side` structure plus their Tailwind class contracts, and spread extra attributes (`id`, `role`, `tabindex`, `aria-*`, `data-*`) onto the root like React's `...props`. `ConversationMessage` keeps the author header (rendered only with a non-empty author) with the decorative `aria-hidden` dot, `status` replacing the tabular `time`, `end`→`default`/`start`→`muted` bubble tones, the full-width bubble/content override exactly as `cn`/tailwind-merge resolves it, the optional footer, root attributes such as `data-message-role`, and `MessageBlock`'s editable `bubbleProps` as `bubble_role`/`bubble_tabindex`/`bubble_label`/`on_bubble_click`/`on_bubble_keydown`. `AISuggestions` keeps the optional uppercase heading, `ul`/`li` chip list, `type="button"` chips, and `on_select` with the clicked `AISuggestion`. The pure `centreOutOrder` stagger is `modus_ui_contracts::centre_out_order`, validated against `apps/desktop/ui-contracts/agent/centre-out-order.cases.json` alongside the TypeScript component. SSR emits the settled frame: `data-motion="animated"` with per-chip `data-stagger-delay-ms` (centre-out distance × 45 ms), or `data-motion="static"` and no delays when the host passes `reduced_motion` (React's `reducedFade`: opacity-only, no stagger, layout or tap motion). Host-bound limits: `AnimatePresence` enter/exit (opacity, scale 0.94, y 6 px), the spring (`bounce: 0.1`, `duration: 0.25`) and stagger playback, `layout` reflow animation, `whileTap` press scale, `prefers-reduced-motion` detection, any rAF/measurement, `BubbleContent asChild` (Radix `Slot`), conflict-merging of arbitrary caller `class` strings (appended, not merged), and keyboard activation policy such as `MessageBlock` opening the editor on Enter/Space only when the bubble itself is the event target.

- `components/ui/Tooltip.tsx`, `Panel.tsx`, `ContentTransition.tsx`, and `SelectControl.tsx`: `modus-ui-kit` now ships `TooltipPopupFrame` (open positioner/popup frame with `data-open`/`data-side`/`data-align`, scale/fade motion classes, and `data-side-offset` for the host positioner), `ContentTransitionFrame` (settled keyed wrapper with `data-transition-key`), and a controlled `SelectControl` (combobox trigger, placeholder/disabled/required state, hidden form input, listbox options/groups with `aria-selected`, `data-selected`/`data-highlighted`/`data-disabled`, check indicator, and decoded `on_value_change` on option click). `Panel.tsx` was already covered by `PanelHeader`/`EmptyStateContent`. Selection state reuses `modus_ui_contracts::select_control_model`, so the empty-option sentinel and label fallback stay pinned by `select-control.cases.json`; SSR tests also assert that the Rust class strings appear verbatim in the React sources. Host/plugin responsibilities: Base UI tooltip hover/focus delays and provider grouping, trigger `data-popup-open` marking, portals, focus guards and inert backdrops, floating positioning (inline `style` and `--anchor-*`/`--available-*`/`--transform-origin` variables), select typeahead and keyboard highlight movement, open/close state, and the motion runtime (tooltip starting/ending styles, `ContentTransition` fade-out-then-in swap via `motion_tween`/`motion_offset`/`swap_motion_transition`, `EmptyState` entrance).

- `components/shell/navigation-state.ts`, `components/sidebar-session-order.ts`, `components/code/lineFlash.ts`, and `components/question/questionPromptText.ts`: primary navigation normalization/settings restoration, session ordering and drag-move projection, editor line clamping, and localized app-authored question prompt copy with stale-main-copy passthrough. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/shell-state.cases.json` alongside the TypeScript renderer; localStorage persistence, editor timers, Base UI interaction, and React locale subscriptions remain host-bound.
- `components/shell/{AppShell,AppRail,AppSidebar,ContextSidebar,MainSurface,TopBar}.tsx` and the `NavRail` primitive they compose: the shell/layout components now have controlled Dioxus SSR counterparts in `modus-ui-kit` (`AppShell`, `AppRail`, `AppSidebar`, `ContextSidebar`, `MainSurface`, `TopBar`, `NavRail`, `NavRailItem`, `NavRailReveal`, and the static `ModusBot` mark). They preserve the `data-shell-layer` regions in React order (`app-shell` → rail → sidebar → main → activity → children, with `top-bar` inside `main-surface`), `data-testid` hooks, `data-glass-mode`, `data-destination`/`data-pinned` on the sidebar slot, `data-compact`/`data-expanded`/`data-overlay`/`data-pinned`/`data-reduced-motion` on the nav, `data-current` and `aria-current="page"` on the active item, the `Primary navigation` landmark label, pin-button `aria-pressed`, the compact menu `aria-expanded`, `data-top-chrome-clearance`, all Tailwind/app classes, localized labels via `modus_ui_contracts::shell_text`, and Tabler-equivalent icon geometry. Slots are explicit props: `AppShell` `rail`/`sidebar`/`main`/`activity`/children, `AppSidebar` `before_projects` (rendered only while expanded) and `context_list` (the React children, wrapped in the `context-sidebar` region while expanded, otherwise a `flex-1` spacer). The new pure layout logic lives in `modus-ui-contracts::shell_layout`: width constants (`APP_RAIL_WIDTH`, `NAV_RAIL_COLLAPSED_WIDTH`, `NAV_RAIL_EXPANDED_WIDTH`), `NAV_RAIL_COMPACT_QUERY`, `SIDEBAR_PINNED_KEY`, `app_sidebar_reserved_width`, the exact `"true"`-only `parse_sidebar_pinned`/`serialize_sidebar_pinned` storage codec, and `nav_rail_layout`, which derives the settled nav frame (`expanded`, `overlay`, `floating`, `width`, compact sheet mounting) from pinned/compact/sheet-open/pointer/keyboard-focus/hold inputs. It is validated against `apps/desktop/ui-contracts/agent/shell-layout.cases.json` alongside the React `NavRail`/`AppSidebar` helpers; primary-destination normalization stays in the existing `shell_state` port and is not duplicated. Host-bound limits: the components render the settled frame for host-supplied `NavRailInput` state, so the host/plugin owns `localStorage` reads/writes of `modus.sidebar.pinned`, the `(max-width: 640px)` media query, pointer enter/leave and hover-close delay, keyboard focus-within tracking, `hold`/`collapse` coordination, Escape-to-close and sheet focus moves, `prefers-reduced-motion` detection, Motion width/opacity/translate playback and `ModusBot` animation (SSR emits React's resting styles), primary navigation and routing (`on_navigate` only reports the destination), session creation, the settings portal, window drag regions/traffic-light chrome (only the clearance padding is rendered), IPC, and glass material application.

- `shared/automation-schedule.ts`: once/daily/weekly occurrence projection, IANA timezone validation, calendar-day scanning, missed-occurrence summarization, local wall-time validation, DST gap rejection, and ambiguous-fold first-instant selection. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/automation-schedule.cases.json` alongside the TypeScript shared module using `chrono`/`chrono-tz`; automation persistence, wake scheduling, and command execution remain host/backend concerns.

- `shared/group-work-state.ts` integration validators: persisted integration preview/record shape validation, SHA/fingerprint bounds, safe-relative changed/conflict path rejection, commit/file-count ceilings, safe-integer versions, status unions, and optional field acceptance. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/group-integration.cases.json` alongside the TypeScript shared module; integration preview generation, Git apply, and database persistence remain host/backend concerns.

- `renderer/lib/agentErrors.ts`: agents IPC error presentation, including known-code localized copy, catalog-missing code fallback, unknown wire-code passthrough, and Electron invocation-prefix stripping. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/agent-errors.cases.json` alongside the TypeScript renderer; IPC construction and error throwing remain host/backend concerns.

- `renderer/features/doom/wide-protocol.ts` and `volume.ts`: widescreen render sizing, Doom keyboard-event mapping, deterministic GZDoom startup arguments, and volume validation/conversion. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/doom-protocol.cases.json` alongside the TypeScript runtime helpers; canvas/runtime ownership, pointer lock, process lifecycle, and audio routing remain host integration concerns.

- `renderer/features/doom/input-controller.ts`: physical keyboard-code resolution and Doom internal key mapping, including WebView2/accessibility fallbacks, arrows-as-WASD aliases, modifiers, digits, letters, and F1–F12. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/doom-input.cases.json` alongside the TypeScript controller; pointer lock, DOM listener registration, focus restoration, and runtime pause/resume remain host integration concerns.

- `shared/doom-text.ts`: DOOM home/game iframe copy across English, Portuguese, and Chinese with locale normalization and English fallback. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/doom-text.cases.json` alongside the TypeScript shared module; iframe focus/runtime messaging remain host integration concerns.

- `renderer/features/agents/AvatarOptionGroup.tsx`: avatar-picker radio keyboard movement, including cyclic disabled-option skipping and Home/End selection, plus option-label humanization. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/avatar-options.cases.json` alongside the TypeScript component model; focus movement, sliding selection-ring animation, and option rendering remain host interaction concerns.

- `shared/managed-process.ts`: compact elapsed labels for managed terminal/process rows, including second flooring, minute/hour composition, negative clamping, and non-finite input handling. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/managed-process.cases.json` alongside the TypeScript shared module; process lifecycle, IPC, and terminal rendering remain host/backend concerns.

- `features/composer/useAnchoredPopupStyle.ts`: viewport-fixed mention/slash popup geometry, including upward offsets, horizontal padding, fixed mention width, max-width clamping, and slash narrow-width clamping. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/anchored-popup.cases.json` alongside the TypeScript renderer; ResizeObserver/scroll listeners, portal mounting, and DOM measurement remain host-bound.

- `renderer/lib/monaco.ts` color normalization: hex passthrough and CSS `rgb()`/`rgba()` conversion into Monaco `#RRGGBB[AA]`, including alpha rounding, component clamping, invalid-input rejection, and JavaScript-compatible unanchored matching. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/monaco-color.cases.json` alongside the TypeScript renderer; Monaco loading, workers, token reading, and editor registration remain host-bound.

- `features/diff` UI state helpers: expansion-set toggling, stale expanded-row pruning, keyed cache pruning with insertion order, and workspace path splitting across forward/backward separators. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/diff-state.cases.json` alongside the TypeScript renderer; git status collection, diff loading, virtualization, and scrolling remain host-bound.

- `features/agents/ModelPicker.tsx` search normalization: NFKD decomposition, combining-mark removal, and lowercase matching while preserving whitespace and non-Latin text. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/search-normalize.cases.json` alongside the TypeScript picker; popover state, keyboard interaction, and rendering remain host-bound.

- `features/inspector/SubagentsPanel.tsx` conflict-resolution prompt construction: subagent title fallback, parent/worktree path fallback, branch/base SHA fallback, changed/conflict file list fallback, and the exact multiline instruction body. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/conflict-resolution-prompt.cases.json` alongside the TypeScript panel; git mutation, prompt submission, and panel rendering remain host/backend concerns.

- `features/inspector/subagentWorktreeReview.ts` (extracted from `SubagentsPanel.tsx`) subagent worktree review projection: card visibility (hidden only for a missing or `cleaned` worktree), composer replacement selection (conflict-choice card only for the session the user opened it for while `conflict`, otherwise the review card), per-status title/detail copy, the ordered action list with indices and `recommended` flags (`ready` → Review/Apply/Open; `running` → Review/Open; `no_changes` and `applied` without a pending merge → Review/Open/Cleanup; `applied` with a pending merge → Review/Open/Abort; `conflict` → Review/Open/Resolve conflict), busy labels and disabled states (any non-empty busy key disables every action except Review; Apply is also disabled by a non-empty apply-blocked reason), the apply-blocked reason derived from parent git status (pending merge wins over staged/unstaged counts), the stats chip (only when `fileCount > 0`, singular/plural noun), the conflict-choice file preview (first four files plus `+N`), the conflict-choice session after an apply, Review/Open path fallbacks, and the watcher/stats plan (sessions with a non-empty path and base SHA whose card is visible, exact-path dedupe, and normalized backslash/trailing-slash/lowercase paths for change-event matching). `modus-ui-contracts` exposes these as `should_show_subagent_worktree_review_card`, `subagent_composer_replacement`, `subagent_worktree_review_card_model`, `subagent_worktree_apply_blocked_reason`, `subagent_conflict_choice_model`, `subagent_conflict_choice_after_apply`, `subagent_worktree_action_targets`, `subagent_worktree_watch_plan`, and `normalize_subagent_worktree_path`, validated against `apps/desktop/ui-contracts/agent/subagent-worktree-review.cases.json` alongside the TypeScript model. Host/backend-bound: `diff.status`/`diff.statsSince` queries, `git.watch`/`git.unwatch` subscriptions and change events, the apply/abort/cleanup worktree IPC and every git mutation, root-agent prompt submission, opening files/the Changes panel, busy/error/conflict-choice React state, and card rendering.

- `components/question/QuestionCard.tsx` question-card draft selection: text/multi/single kind selection, recommended-option preference, first-option fallback, and empty multi/free-text drafts. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/question-card-draft.cases.json` alongside the TypeScript card; keyboard interaction, pagination, submission, and rendering remain host integration concerns.

- `features/composer` misc helpers: build/plan mode cycling, queued-prompt whitespace preview, and pickable-model availability/enabled/hidden-provider filtering. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/composer-misc.cases.json` alongside the TypeScript composer; editor state, model persistence, and picker rendering remain host integration concerns.

- `renderer/lib/uiIntl.ts`: narrow relative timestamps and compact ages across regional locales, including zero/negative clamping, minute/hour/day/week thresholds, day-capped relative output, grouping, and traditional versus simplified Chinese week presentation. `modus-ui-contracts` validates this behavior with ICU4X against `apps/desktop/ui-contracts/agent/ui-intl.cases.json` alongside the TypeScript renderer; locale discovery and React subscriptions remain host-bound.

- `features/dictation/dictationModel.ts` and `features/dictation/dictationSessionModel.ts`: availability (JS-truthy host veto, missing recognition), transcript split/merge/insertion with ECMAScript `\s`/`trim` whitespace, shared word prefix, `m:ss` clock (floor, negative clamp, `NaN:NaN`/`Infinity:NaN`, `Number#toString` minutes), fast-attack/slow-release level smoothing and analyser RMS level (array-like holes as centre, `Math.max`/`Math.min` NaN propagation, V8 fdlibm `Math.exp` for bit-identical output), Web Speech error mapping and benign codes, status labels, plus the session phase machine extracted from `useDictation` (start/startFailed/stop/cancel/end/availability, live/toggle, commit text, stop control). `modus-ui-contracts` validates this against `apps/desktop/ui-contracts/agent/dictation-model.cases.json` alongside the TypeScript renderer. Known divergence: TS error lookup reads `Object.prototype` keys (for example `constructor`); Rust maps only the five own codes.
- `crates/modus-ui-kit` `DictationButton` and `DictationDune`: controlled toolbar pill (recording clock, `aria-pressed`, inert `aria-disabled`/`aria-description` unavailable state) and a static SSR frame of the dune panel (`data-phase`, `data-reduced-motion`, per-word spans plus `sr-only` transcript, placeholder, `role="status"` error/status text, clock, cancel and stop-and-insert controls with the finishing-disabled state). Host-bound: the Web Speech session and microphone analyser, the 250 ms recording clock, `prefers-reduced-motion` detection, the canvas dot dune with its rAF loop, smoothing, grain spawning toward new words and ResizeObserver repaints (reduced motion paints once at `DICTATION_DUNE_REDUCED_MOTION_LEVEL` with no grains), focus retention via mousedown `preventDefault`, and the Composer integration.

## Composer chrome slice

`crates/modus-ui-kit/src/composer_chrome.rs` adds controlled Dioxus SSR ports of the small composer chrome leaves. Each component renders the settled, static markup of its React counterpart; every stateful or side-effecting concern is passed in by the host.

| Rust component | React source | Stable contract | Host-bound |
| --- | --- | --- | --- |
| `ContextToken` / `ComposerTokenContent` | `ContextToken.tsx`, `composerTokens.tsx` (`TokenContent`) | `group/token` wrapper, label/detail/accent from the existing `composer_token_content` model, `type="button"` remove control with `aria-label`/`title` `Remove <label>` | icon asset resolution (optional `icon` slot), remove action |
| `QueuedPromptStrip` | `QueuedPromptStrip.tsx` -> `components/conversation/message-queue.tsx` | empty queue renders nothing; `section[aria-label="Queued messages"][data-slot="message-queue"]`, arrival-order rows, collapsed preview, optional `N image(s)` count, `Remove queued message: …`, `Reorder message: …` and closed `Mais ações para: …` (`aria-haspopup="menu"`, `aria-expanded="false"`) controls | drag/reorder, more-actions menu, clipboard, edit/steer, queue mutation and IPC; the reorder/menu controls render disabled placeholders |
| `ComposerDock` | `ComposerDock.tsx` | single raised surface with `data-composer-surface`, `data-testid="composer-dock"`, `data-ui-surface="raised"`, optional rail stack above the input slot, no overflow clipping | rail selection, input/editor contents, width-tier measurement |
| `ComposerRail` / `ComposerRailReviewButton` | `ComposerRail.tsx` | toggle `button[tabindex="-1"][aria-expanded]` that prevents mousedown focus theft, chevron `data-open` when expanded, optional trailing actions, expanded body inside `data-collapsible-motion` | expanded state (`on_expanded_change`), `CollapsibleMotion` playback and reduced-motion detection, review navigation |

Pure logic for this slice lives in `crates/modus-ui-contracts/src/composer_chrome.rs` (`context_token_view`, `context_token_remove_label`, `queued_attachments_label`, `queued_prompt_rows`) and mirrors `features/composer/composerChromeModel.ts`. It reuses the already-ported token metadata and queued-prompt whitespace preview instead of duplicating them. Both languages are validated against `apps/desktop/ui-contracts/composer/composer-chrome.cases.json`, which also pins the stable class strings; the React DOM is checked by `composerChrome.contract.test.tsx` and the Dioxus SSR output by `crates/modus-ui-kit/tests/composer_chrome.rs`.

`Composer.tsx` integration is unchanged: React keeps mounting the React components, and the Rust versions are additive until a UI plugin mounts them. Editor focus/caret, motion playback, width tiers, drag, queue mutation and IPC must stay in the host/plugin runtime when that happens.

## Files panel slice

`features/files/filesPanelModel.ts` holds the pure logic previously inlined in `FilesPanel.tsx`: tree width clamp, markdown detection, workspace path join, case/separator-insensitive path matching, open-file reload matching for watch bursts, watched-root event matching, editable content of a read, dirty-draft and own-write echo checks, reveal ancestor dirs, open/switch/reveal decisions (keep draft, ask Save / Discard / Cancel, proceed/show), tree flattening and filtering, tree placeholder state, row indentation, breadcrumb model, viewer mode and parent path. `crates/modus-ui-contracts/src/files_panel.rs` mirrors it, and both languages are validated against `apps/desktop/ui-contracts/agent/files-panel.cases.json` (`filesPanelModel.contract.test.ts` and `crates/modus-ui-contracts/tests/files_panel.rs`). The fixture pins JS semantics such as `String#trim`, `toLowerCase`, ASCII-only `/i` matching for markdown extensions and JS-falsy `cwd`/`error`. Material file icon selection (`material_icon_id_for_*`), the files/search catalog (`files_search_text`) and `has_live_files_watch` were already ported and are reused, not duplicated.

`crates/modus-ui-kit/src/files_panel.rs` adds controlled SSR frames, validated by `crates/modus-ui-kit/tests/files_panel.rs` against the React DOM:

| Rust component | React source | Stable contract | Host-bound |
| --- | --- | --- | --- |
| `UnsavedChangesDialogFrame` | `UnsavedChangesDialog.tsx` | nothing when closed; `data-open` backdrop and `role="alertdialog"` popup with `data-unsaved-dialog`, `tabindex="-1"`, labelled/described title and description, `role="alert"` save error, Cancel / Discard / Save order and classes, all disabled while `busy`, localized strings | Base UI portal, focus trap and guards, Save initial focus, Esc as Cancel, outside inert, open/close motion, save/discard mutations |
| `FileTreeRow` | `FilesPanel.tsx` `FileRow` | `button[type=button][title=relativePath]`, `8 + depth * 12` px indent, selected/hover tone, chevron `data-open`, loader while loading, spacer for files, material icon `img` | icon URL resolution and Tabler fallback icon (slot), toggle/open activation, directory listing IPC |
| `FileTreeMessage` | tree placeholder | `files.noWorkspace` / `files.empty` / `files.noMatches` from `FileTreeListState`; nothing for rows | filter input state |
| `FileBreadcrumb` | `FileBreadcrumb` | workspace root (`files.workspaceFallback` without cwd), path segments, last segment emphasis, unsaved dot `role="img"` | dirty state |
| `KeptDraftNotice` | kept-draft strip | `role="status"`, `data-kept-draft-notice` | when to show it (reveal of the open dirty file with a line) |
| `FileViewerEmpty` / `FileViewerCentered` | `FileViewer` empty/error/binary states | static `EmptyStateContent` with the folders glyph; centered muted message | entrance motion, preview host, markdown preview, Monaco `CodeViewer` |

Also host-bound: file read/write and watch IPC, watcher subscription and reload policy wiring, tree resize pointer handling, toolbar menus/clipboard/open-in-OS actions, reveal navigation and global keyboard events. `FilesPanel.tsx` keeps mounting the React components; the Rust frames are additive until a UI plugin mounts them.

## Conversation rendering leaves slice

`components/conversation/{bubble,message,c-message-3,message-queue,citation}.tsx` and `conversation.css` were audited against the existing ports. `bubble.tsx` is identical to `components/ui/c-message-3-utils/bubble.tsx` and `citation.tsx` already has the `Citation` counterpart, so neither gets a second contract; `conversation.css` only maps theme variables and styles citations, which stay host CSS.

| Rust component | React source | Stable contract | Host-bound |
| --- | --- | --- | --- |
| `MessageQueue` (`crates/modus-ui-kit/src/message_queue.rs`) | `components/conversation/message-queue.tsx` | `section[aria-label="Queued messages"][data-slot="message-queue"]`, `ol`/`li.group/queue-row` rows, collapsed preview, optional `N image(s)`, `Remove queued message: …`, `Reorder message: …` handle (enabled with hover/focus grip swap only when `on_reorder` is passed), optional `Enviar agora` button (disabled with `data-disabled` and `Enviando…` while a row is `sending`), closed `Mais ações para: …` trigger, and the `Nenhuma mensagem na fila.` empty state; ArrowUp/ArrowDown on the handle report the swapped order | `motion/react` enter/exit and `Reorder` drag (and the runtime `style` they write), the Base UI menu popup (Copy message / Move to top) and its generated trigger `id`, clipboard, the preview `DOMRect` React passes to `onSendNow` (Rust reports the id only), queue mutation and IPC |
| `MessageWithHeader` (`crates/modus-ui-kit/src/conversation_message.rs`) | `components/conversation/c-message-3.tsx` + `conversation/message.tsx` | always-rendered author header with `aria-hidden` dot and tabular time, full-width `muted` bubble on both sides with the `cn`-resolved bubble/content override, optional footer, root attribute spread; only `MessageContent` (`group-data-[align=end]/message:*:data-slot:self-end`) and `MessageFooter` (no `self-end`) classes differ from the `ui/c-message-3-utils` variants | streaming/markdown body content, link runtime, scroll and measurement |

`QueuedPromptStrip` now renders through `MessageQueue` without send/reorder handlers, so its output is unchanged. Pure queue logic lives in `crates/modus-ui-contracts/src/message_queue.rs` (`message_queue_rows`, `queued_message_labels`, `move_queued_message`, `MESSAGE_QUEUE_EMPTY_LABEL`) and mirrors `components/conversation/messageQueueModel.ts`, which `message-queue.tsx` and `composerChromeModel.ts` consume; it reuses `queued_attachments_label` instead of duplicating it. Both languages are validated against `apps/desktop/ui-contracts/composer/message-queue.cases.json` (row projection, edge/no-op moves, stable classes, and the exact React `MessageWithHeader` markup); the React DOM is checked by `messageQueue.contract.test.tsx` and the Dioxus SSR output by `crates/modus-ui-kit/tests/message_queue.rs`. React keeps mounting the React components.

## Remaining `components/ui` primitives slice

Pure logic from the last unported `components/ui` primitives is exported from the React sources and ported to `crates/modus-ui-contracts/src/ui_primitives.rs`; both sides run `apps/desktop/ui-contracts/agent/ui-primitives.cases.json` (`uiPrimitives.contract.test.ts` and `crates/modus-ui-contracts/tests/ui_primitives.rs`, floats within `floatTolerance`). Settled, controlled Dioxus SSR frames live in `crates/modus-ui-kit` and are pinned against the React/Base UI DOM by `crates/modus-ui-kit/tests/remaining_primitives.rs`. React integration is unchanged; the Rust frames are additive.

| React source | Rust contract | Rust SSR frame | Host-bound |
| --- | --- | --- | --- |
| `CollapsibleMotion.tsx` | `CollapsibleMotionPreset`, `collapsible_motion_transitions` (per-preset outer/inner transitions, reduced-motion fade + height snap, `-6` offset) | `CollapsibleMotionFrame` (mounted only while open, `data-collapsible-motion`, resting height/opacity) | `AnimatePresence` playback, `useReducedMotion` |
| `collapsible.tsx` | — (Base UI wrapper, no own logic) | `Collapsible`, `CollapsibleTrigger`, `CollapsibleContent` (`data-open`/`data-closed`, `aria-expanded`, `aria-controls` only while the panel is mounted, closed panel unmounted) | Base UI toggling, generated ids, keyboard, panel height animation |
| `trace.tsx` | — (static structure) | `Trace`, `TraceLine` (`TraceStatus`), `TraceIcon`, `TraceTitle`, `TraceDescription`, `TraceCollapsible`, `TraceCollapsibleTrigger` (chevron), `TraceCollapsibleContent` | collapsible behavior as above, chevron rotation transition; `cn`/tailwind-merge conflict resolution is not reproduced (classes are joined) |
| `MorphingDialog.tsx` | `morphing_dialog_ids`, `resolve_morphing_dialog_open`, `morphing_dialog_open_change` (controlled vs uncontrolled), `morphing_dialog_spring` (`MOTION_SPRING.morph`) | `MorphingDialogTriggerFrame`, `MorphingDialogFrame` (root/scrim/content, renders nothing while closed), `MorphingDialogTitle`, `MorphingDialogClose` | portal into `document.body`, shared-layout morph (`layoutId`), Escape/outside-click dismissal, initial focus and focus return, body scroll lock, click handlers |
| `ImageViewer.tsx` | `image_viewer_stage` (padded fit within 72% width / 1180 px and 62% height), `image_viewer_draw_point` (clamped 0..1 stroke point), `image_viewer_export_size` (2400 px cap), `image_thumb_natural_size`, `image_viewer_alt`, `image_viewer_save_name`; motion presets reuse the existing `image_viewer_motion` | `ImageThumbFrame`, `ImageViewerFrame` (settled backdrop/stage/toolbar for a precomputed stage, drawing canvas and Undo/Cancel/Save, Draw only when editable) | image loading/decoding, viewport resize, pointer capture and stroke events, canvas drawing/encoding, copy/save IPC, enter/exit motion, zoom gestures |
| `nativeSurface.tsx` | `NativeSurfaceSuppression` (reference-counted leases, idempotent release, never negative), `native_surface_sync_action`, `STREAMDOWN_MERMAID_FULLSCREEN_SELECTOR` | — (no markup) | React context/effects, the body `MutationObserver` for the Streamdown mermaid fullscreen portal, hiding native browser views |
| `MenuRow.tsx` | — | already ported as `MenuRow` (`crates/modus-ui-kit/src/menu.rs`); not duplicated | Base UI menu highlight/keyboard |

`TablerIcon`/`TablerGlyph` in `crates/modus-ui-kit/src/icons.rs` render the static Tabler outline glyphs these frames need (chevron, pencil, copy, download, rotate, x). Inline pixel styles are rounded to 4 decimals to match browser style serialization.

## Composer remaining pure models

`crates/modus-ui-contracts/src/composer_models.rs` ports the last pure composer logic that still lived inside hooks and the mention editor. It reuses the existing `context_item_key`, `is_pickable_model`, `selectable_models`, `model_thinking_options`, and `selected_thinking_option` ports instead of duplicating keyboard, submission, mention/slash menu, token, misc, restore, chrome, or dictation contracts. Both languages are validated against `apps/desktop/ui-contracts/composer/composer-models.cases.json` (`composerModels.contract.test.ts` and `crates/modus-ui-contracts/tests/composer_models.rs`).

| TypeScript source | Rust contract | Host-bound |
| --- | --- | --- |
| `composerImagesModel.ts` (from `useComposerImages.ts`) | accepted MIME/size gate, `image` file-name fallback, six-image cap on append, remove/update by id, `.png` rename after edit, data-URL payload, prompt attachment projection | `FileReader`, `crypto.randomUUID`, paste/drag handling, React state |
| `sessionModelSelectorsModel.ts` (from `SessionModelPicker.tsx`) | prompt-bar rows (`providerName ?? provider` tag), effective model, blocked/pick/model/default label kind, effort options and saved-effort scoping per session/model, disabled/running flags, `agent.setModel` payload, remembered effort, run-active error detection | `agent.setModel` IPC, save-in-flight ref, localized labels, `onChanged`/`onError` |
| `mentionEditorModel.ts` (from `MentionEditor.tsx`) | non-breaking-space normalization, text/break/token flattening with merged text parts, flat and ordered-part snapshots (byte-equal `JSON.stringify` strings), re-seed decision, seed node order with token spacers, replace-start clamp, UTF-16 text-node offset lookup | contenteditable DOM walking, `Range`/`Selection`/caret, token element rendering, input/paste/key events, focus |
| `mentionMenuModel.ts` / `slashMenuModel.ts` additions (from `useComposerMentions.ts` / `useComposerSlash.ts`) | `context.search` request shape (`kind` only for drill-ins), category-root Backspace check, slash highlight clamp | `context.search`/`skills.list` IPC, async cancellation, React state |

No `modus-ui-kit` frame is added in this slice: `SlashMenu`, `ContextMentionMenu`, and the model picker render inside host-positioned popovers with hover-driven highlight, host-resolved icon assets/`ReactNode` action icons, and Base UI picker coordination, so they are not yet clearly controlled SSR frames. `Composer.tsx` integration is unchanged.

## Diff target selection slice

`features/diff/diffTargetModel.ts` now owns the pure review-target projection and workspace-path identity normalization that were inline in `DiffPanel.tsx`. `crates/modus-ui-contracts/src/diff_target.rs` mirrors both as typed Rust contracts: `diff_target_for_scope` produces the shared `DiffTarget` union for unstaged/staged/commit/branch/last-turn (and no target for `all-commits` or missing required ids), while `normalize_diff_path` performs the separator/trailing-slash/case normalization used only for identity comparisons. Both languages execute `apps/desktop/ui-contracts/agent/diff-target.cases.json`; review IPC, React state, git loading, tree rendering, and mutations remain host-bound. The existing change-tree/change-badge contracts were already ported in `lib.rs` and are not duplicated by this slice.

## Diff change tree slice

`crates/modus-ui-contracts/src/change_tree.rs` now owns the diff scope predicate, status-badge priority classification, path splitting, compacted change-tree construction, and flattened tree rows as a focused Rust module rather than inline `lib.rs` helpers. The shared `apps/desktop/ui-contracts/agent/change-tree.cases.json` fixture remains the behavioral source for both TypeScript and Rust. Git IPC, review loading, tree expansion state, virtualization, row actions, and preview rendering remain host-bound.

## Agent status slice

`features/agent/runStage.ts` remains the TypeScript owner of the live run-stage scan, while `crates/modus-ui-contracts/src/run_stage.rs` now owns the Rust mirror as a typed module instead of inline `lib.rs` helpers. The shared fixture `apps/desktop/ui-contracts/agent/run-stage.cases.json` covers `toolStage` clipping/aliases/basenames, newest-first `currentRunStage` parallel-tool semantics, and `runStageText` key/vars projection.

`RetryStatusBar.tsx` now delegates its pure countdown/attempt suffix and working label to `retryStatusModel.ts`; `crates/modus-ui-contracts/src/agent_status.rs` mirrors those functions against `apps/desktop/ui-contracts/agent/retry-status.cases.json`. `crates/modus-ui-kit/src/agent_status.rs` also modularizes the existing `WorkingText` SSR primitive and adds `RetryStatusBarFrame`, a settled controlled frame preserving the truncation, tooltip, tone, and sweep/pulse/static `data-working-text` contract. Timers, reduced-motion detection, retry lifecycle, and React integration remain host-bound.


## Agent status indicators slice

`crates/modus-ui-kit/src/agent_status.rs` adds `ChatRunStatusFrame` and `WorkingSubagentBarFrame` alongside the existing working/retry frames. The chat status frame preserves the non-layout-shifting composer slot, `role="status"`, truncation/title, `VortexMark`, and optional Activity action; the subagent frame reuses `ComposerRail` and preserves the settled row/task/activity-label structure with the static layout-board glyph. Localization, throttled stage labels, expansion state, row enter/exit motion, preview opening, event streams, timers, and React integration remain host-bound.

## Activity panel chrome slice

`crates/modus-ui-kit/src/activity_panel.rs` ports the settled Activity sidebar shell, error/load-earlier controls, and first-page skeleton to controlled Dioxus frames. `ActivityPanelFrame` owns the borderless sidebar section, machine-readable event count, busy state, and scroll container; `ActivityHistoryControlFrame` preserves the compact retry and load-earlier buttons including the Tabler alert glyph; `ActivitySkeletonFrame` preserves the text-free loading bars. Cursor pagination, event merging, subscriptions, viewport measurement, scroll/click behavior, retries, RunCard projection, localization, timers, and React integration remain host-bound.

## Settings pure model slice

`features/settings/providerModelGroupsModel.ts` owns provider-model grouping independent of localized labels, and `features/settings/approvalProjectModel.ts` owns approval-scope project labels/tabs. `crates/modus-ui-contracts/src/provider_model_groups.rs` and `crates/modus-ui-contracts/src/approval_projects.rs` mirror those pure projections against `apps/desktop/ui-contracts/agent/settings-pure-models.cases.json`. Localization, permission IPC, React state, provider catalog loading, and settings mutations remain host-bound.

## Provider catalog pure model slice

`features/settings/providerCatalogModel.ts` owns provider status, normalized catalog/model search, model filtering, and model ordering. `crates/modus-ui-contracts/src/provider_catalog.rs` mirrors those pure projections against `apps/desktop/ui-contracts/agent/provider-catalog.cases.json`; localized summaries, provider IPC, React state, logos, menus, and mutations remain host-bound.

## Settings layout primitives slice

`crates/modus-ui-kit/src/settings_layout.rs` adds controlled SSR counterparts for the simple settings building blocks: `SettingsNotice`, `SettingsPageHeader`, `SettingsSectionFrame`, `SettingsListFrame`, `SettingsRowFrame`, `ReadOnlyPill`, `SettingsFieldFrame`, `SelectFieldFrame`, `SwitchControlFrame`, `ToggleFieldFrame`, and `SettingsSegmentedFrame`. The frames preserve the settled row/group/notice classes, danger/warning tones and roles, field/select wrappers, Base UI switch state attributes, and reuse the existing `SelectControl` contract/frame. Enter/stagger and sliding-indicator motion, Base UI keyboard/pointer behavior, floating select positioning, permission/settings IPC, localized labels, React state, and mutations remain host-bound.

## Diff commit decorations slice

`features/diff/commitDecorationsModel.ts` owns git `%D` parsing for dense All-commits rows. `crates/modus-ui-contracts/src/commit_decorations.rs` mirrors the typed `CommitTipDecorations` projection against `apps/desktop/ui-contracts/agent/commit-decorations.cases.json`. `crates/modus-ui-kit/src/diff_commit.rs` adds `CommitGraphLane` and `CommitRowHeaderFrame`, controlled SSR frames for the settled continuous-rail/head/merge marker and commit header badges/chevron; `crates/modus-ui-kit/src/diff_rows.rs` adds the settled tree-directory row, change metadata badge/count, and changed-file header frames. Virtualization, collapse state, preview preparation/loading IPC, clipboard/tooltip runtime, mutations, expanded diff content, commit loading/expansion, ref data, and React integration remain host-bound.

## Auto-scroll decision slice

`crates/modus-ui-contracts/src/auto_scroll.rs` now owns bottom distance, scrollability, scroll-to-latest visibility, auto-follow, and pin-on-end decisions as a focused Rust module rather than inline `lib.rs` helpers. Existing shared fixture tests continue to pin TypeScript/Rust behavior. DOM scrolling, viewport observation, timers, session memory, and React integration remain host-bound.

## Agent event history slice

`crates/modus-ui-contracts/src/agent_events.rs` now owns agent-event fold keys, optimistic/delta folding, cursor-range deduplication, append/fold, and older-page prepending as a focused Rust module rather than inline `lib.rs` helpers. Existing shared fixture tests continue to pin TypeScript/Rust behavior. Event transport, subscriptions, cursor pagination IPC, scroll measurement, timeline projection, and React integration remain host-bound.

## Model picker grouping slice

`crates/modus-ui-contracts/src/model_picker.rs` now owns Modus/internal-model detection, hidden picker filtering, selectable-model projection, provider grouping, and unavailable saved-model fallback as a focused Rust module rather than inline `lib.rs` helpers. Existing shared fixture tests continue to pin TypeScript/Rust behavior. Provider IPC, saved-model persistence, menu interaction, motion, and React integration remain host-bound.

## Terminal output and small UI helper slices

`crates/modus-ui-contracts/src/terminal_output.rs` owns terminal command projection and framed-output parsing; `crates/modus-ui-contracts/src/ui_misc.rs` owns tool target paths, file-reference recognition, class joining, and width-tier decisions. The existing shared fixtures continue to pin TypeScript/Rust behavior while process execution, terminal IPC, DOM measurement, and React integration remain host-bound.

## Session UI state and drag geometry slices

`crates/modus-ui-contracts/src/session_ui_state.rs` owns session scroll memory and structured group-error decoding; `crates/modus-ui-contracts/src/drag_geometry.rs` owns rectangle overlap, normalized drag boxes, and minimum-size decisions. Existing shared fixture tests continue to pin TypeScript/Rust behavior while scrolling, pointer capture, DOM measurement, and React integration remain host-bound.

## Inline diff projection slice

`crates/modus-ui-contracts/src/inline_diff.rs` owns edit/write inline-diff construction, line capping, and tool-argument projection as a focused Rust module rather than inline `lib.rs` helpers. Existing shared fixture tests continue to pin TypeScript/Rust behavior while editor integration, Monaco rendering, and React state remain host-bound.

## Resize and motion recipe slice

`crates/modus-ui-contracts/src/motion_contracts.rs` owns resize-gesture state mutation, reduced-motion targets, tween/transition recipes, panel/streaming motion values, icon sizing, incomplete-tag trimming, and byte-limited text decisions as a focused Rust module rather than inline `lib.rs` helpers. Existing shared fixture tests continue to pin TypeScript/Rust behavior while DOM mutation, pointer capture, animation frames, and React integration remain host-bound.

## Streaming reveal indexing slice

`crates/modus-ui-contracts/src/streaming_index.rs` owns UTF-16-aware streaming reveal index progression as a focused Rust module rather than inline `lib.rs` helpers. Existing shared fixture tests continue to pin TypeScript/Rust behavior while timers, frame scheduling, DOM updates, and React integration remain host-bound.

## Browser, draft, navigation, and theme utility slice

`crates/modus-ui-contracts/src/ui_state_utils.rs` owns browser-view bounds comparison, composer-draft emptiness, persisted UI restore projection, navigation-default detection, key/value row conversion, positive integer parsing, thinking-preset detection, theme resolution, and provider-logo key normalization as a focused Rust module rather than inline `lib.rs` helpers. Existing shared fixture tests continue to pin TypeScript/Rust behavior while browser windows, persistence, DOM measurement, and React integration remain host-bound.

## Provider logo resolution slice

`crates/modus-ui-contracts/src/provider_logo.rs` owns provider-logo aliases, asset resolution, fallback labels, color lookup, luminance, fill, and foreground color decisions as a focused Rust module rather than inline `lib.rs` helpers. Existing shared fixture tests continue to pin TypeScript/Rust behavior while static assets, rendering, and React integration remain host-bound.

## Update toast projection slice

`crates/modus-ui-contracts/src/update_toast.rs` owns app-update status-to-toast projection and action metadata as a focused Rust module rather than inline `lib.rs` helpers. Existing shared fixture tests continue to pin TypeScript/Rust behavior while updater IPC, installation, window behavior, and React integration remain host-bound.

## Plan status and criterion evidence slice

`crates/modus-ui-contracts/src/plan_status.rs` owns plan shape normalization, effective build-status fallback, and criterion evidence verification decisions as a focused Rust module rather than inline `lib.rs` helpers. Existing shared fixture tests continue to pin TypeScript/Rust behavior while plan persistence, build execution, evidence collection, and React integration remain host-bound.

## Branch menu grouping slice

`crates/modus-ui-contracts/src/branch_menu.rs` owns local/remote branch grouping, worktree metadata, current-branch marking, busy labels, and empty-state rows as a focused Rust module rather than inline `lib.rs` helpers. Existing shared fixture tests continue to pin TypeScript/Rust behavior while Git IPC, checkout execution, menu interaction, and React integration remain host-bound.

## Member label and branch value slice

`crates/modus-ui-contracts/src/member_labels.rs` owns branch-menu value decoding, UTF-16-safe member disambiguation suffixes, label text composition, and duplicate-title suffix assignment as a focused Rust module rather than inline `lib.rs` helpers. Existing shared fixture tests continue to pin TypeScript/Rust behavior while session membership, Git IPC, menu interaction, and React integration remain host-bound.

## Mention parsing and markdown linking slice

`crates/modus-ui-contracts/src/mentions.rs` owns active mention detection, member suggestions, UTF-16 caret indexing, mention splitting, href recognition, and markdown member linking as a focused Rust module rather than inline `lib.rs` helpers. Existing shared fixture tests continue to pin TypeScript/Rust behavior while text editing, selection state, session membership, and React integration remain host-bound.

## Settings navigation grouping slice

`crates/modus-ui-contracts/src/settings_nav.rs` owns diacritic-insensitive settings search filtering and section grouping as a focused Rust module rather than inline `lib.rs` helpers. Existing shared fixture tests continue to pin TypeScript/Rust behavior while settings persistence, navigation routing, and React integration remain host-bound.

## Files, provider grouping, and queued restore slice

`crates/modus-ui-contracts/src/files_provider.rs` owns files-watch capability detection, PDF refit epsilon decisions, provider model grouping, and queued-prompt draft restoration as a focused Rust module rather than inline `lib.rs` helpers. Existing shared fixture tests continue to pin TypeScript/Rust behavior while file watching, PDF rendering, provider IPC, composer state, and React integration remain host-bound.

## Model thinking selection slice

`crates/modus-ui-contracts/src/model_thinking.rs` owns reasoning-level option projection, selected/default thinking resolution, labels, and compact model identity labels as a focused Rust module rather than inline `lib.rs` helpers. Existing shared fixture tests continue to pin TypeScript/Rust behavior while model catalog IPC, persistence, menu interaction, and React integration remain host-bound.

## Runtime state leaf slice

`crates/modus-ui-contracts/src/runtime_state.rs` owns the pure pending-update gate and terminal resize dimension clamping contracts as a focused Rust module rather than EOF inline `lib.rs` helpers. Update orchestration, process lifecycle, PTY integration, and terminal rendering remain host-bound.

## Permission tool description slice

`crates/modus-ui-contracts/src/permission_describe.rs` owns pure edit-diff extraction and tool permission descriptions as a focused Rust module rather than inline `lib.rs` helpers. CDP execution, permission prompts, UI presentation, and host tool invocation remain host-bound.

## Locale catalog slice

`crates/modus-ui-contracts/src/locale_catalog.rs` owns group-room locale resolution plus the main/Modus localized text catalogs as a focused Rust module rather than a large inline `lib.rs` tail. Locale detection inputs, persistence, React rendering, and host integration remain host-bound.

## Composer input interaction slice

`crates/modus-ui-contracts/src/composer_input.rs` owns pure composer keyboard actions, slash command catalog/filtering/menu rows, mention query/menu/indexing, message-part assembly, and submission preparation as a focused Rust module rather than inline `lib.rs` helpers. DOM focus, caret measurement, key event wiring, IPC submission, and React integration remain host-bound.

## Run card and session state slice

`crates/modus-ui-contracts/src/run_state.rs` owns pure run-card tool metadata, project activity run-card projection, agent dialog errors, profile-generation gating, latest status, and chat-running state as a focused Rust module rather than inline `lib.rs` helpers. Runtime event ingestion, IPC, timers, and React integration remain host-bound.

## Markdown, subagent, and workspace-link leaf slices

`markdown_math.rs`, `subagent_state.rs`, and `workspace_links.rs` now own pure math delimiter normalization, pending request/subagent projections, and search/workspace href parsing as focused Rust modules rather than inline `lib.rs` helpers. Runtime event ingestion, navigation side effects, DOM interaction, IPC, and React integration remain host-bound.

## Composer draft and design prompt slice

`crates/modus-ui-contracts/src/composer_draft.rs` owns pure empty-draft construction, context/design item insertion, image/annotation normalization, and design-event prompt input projection as a focused Rust module rather than inline `lib.rs` helpers. DOM selection, canvas capture, file upload, IPC submission, and React integration remain host-bound.

## Conversation presentation state slice

`crates/modus-ui-contracts/src/conversation_presentation.rs` owns pure timeline presentation splitting, avatar/member presentation, run token/model labels and formatting, subagent prompt visibility, avatar seeds, and session activity reduction as a focused Rust module rather than inline `lib.rs` helpers. Runtime event ingestion, timers, DOM rendering, IPC, and React integration remain host-bound.

## Session view contract slice

`crates/modus-ui-contracts/src/session_view_contracts.rs` owns pure search output parsing, UTF-16/path/file formatting, context chips, message previews, rail/timeline projections, usage/elapsed formatting, optimistic prompt events, composer submission gates, and plan-source projection as a focused Rust module rather than the remaining inline `lib.rs` implementation tail. Runtime ingestion, DOM measurement, timers, IPC, and React integration remain host-bound.

## Diff panel identity slice

`crates/modus-ui-contracts/src/change_tree.rs` now also owns the stable review-scope order/metadata contract, and `crates/modus-ui-contracts/src/diff_state.rs` owns file-preview request cache identity. The shared `diff-panel.cases.json` fixture runs in both TypeScript and Rust while React state, preview loading IPC, cache lifetime, and diff rendering remain host-bound.

## Diff panel menu chrome slice

`crates/modus-ui-kit/src/diff_menu.rs` owns controlled Dioxus frames for the scope toolbar trigger, +/- totals, linked-worktree chip, branch-switcher trigger, tree/refresh icon buttons, commit launcher, overflow trigger, layout submenu, whitespace switch, commit choice content, menu actions, checkable rows, submenu triggers, and empty rows. `crates/modus-ui-kit/src/diff_states.rs` owns the repository/no-change empty heroes and action/merge warning banners. `crates/modus-ui-kit/src/diff_preview.rs` owns settled preview notices for unavailable/binary/truncated/oversized states and their host-controlled actions; patch fetching/caching, renderer preloading, theme selection, and external-open IPC remain host-owned. Menu portals, positioning, focus management, virtualized branch/commit lists, refresh mutations, Git actions, dialogs, and review dispatch remain host-owned.

## Inline diff row slice

`crates/modus-ui-kit/src/inline_diff.rs` owns controlled Dioxus rows for add/delete/context/gap lines, pre-highlighted token spans, empty-line rendering, and truncation footers. Syntax highlighting, grammar loading, theme selection, clipboard behavior, and tool-card interaction remain host-owned. `crates/modus-ui-kit/src/diff_tool.rs` owns the static diff-card delta, file header, and copy/expand action chrome while collapse motion, clipboard IPC, file routing, and tool lifecycle remain host-owned.

## Simple settings slice

`crates/modus-ui-kit/src/settings_simple.rs` owns controlled Dioxus composites for the Ask Missing Target switch row, Language select row, and grouped Default Model select row by composing the already-migrated settings primitives. Permission/language/model persistence, localization, native menu rebuilds, provider loading, popup state control, and IPC remain host-owned.

## Personalization settings slice

`features/settings/sections/personalizationModel.ts` owns the pure personalization panel behavior: initial-draft derivation, whitespace-exact dirty checking, edit-clears-message semantics, save acceptance (persisted content becomes the draft and the `settings.appearance.saved` key shows), save-button gating (`!dirty || loading || saving`), load-time textarea blanking, and the override-active/base file + active/inactive status key projection. `crates/modus-ui-contracts/src/personalization_settings.rs` mirrors those projections and validates them against `apps/desktop/ui-contracts/settings/personalization.cases.json` alongside the TypeScript renderer. `crates/modus-ui-kit/src/settings_personalization.rs` adds controlled Dioxus SSR counterparts for the panel chrome (`PersonalizationPanelFrame`, `PersonalizationActionsFrame`, `PersonalizationEditorFrame`, `PersonalizationStatusRowFrame`) by composing the already-migrated settings primitives (`SettingsPageHeader`, `SettingsNotice`, `SettingsSectionFrame`, `SettingsListFrame`, `SettingsRowFrame`, `ReadOnlyPill`), preserving the chip/accent action buttons with Tabler `file-text`/`check` glyphs, the `scroll-thin min-h-[320px] resize-y settings-group` monospace textarea with focus-ring classes, the danger/success notice tones (`SettingsNoticeTone::Success` was added for the `text-success` message), and the working-state save label. Instruction-file persistence, base/override resolution, file opening, localization, working-state animation, disclosure open state, the settings portal, and IPC remain host-bound.

## Acceptance checks for each migrated UI plugin

- No Electron or Node runtime import in renderer/plugin UI code.
- Same visible strings and locale coverage (`en`, `pt`, `zh`) unless a user-approved copy change exists.
- Same keyboard, focus, reduced-motion, and screen-reader behavior.
- Theme tokens only; no hard-coded light-only colors in integrated surfaces.
- Contract tests for every command/event consumed from Rust capabilities.
- Screenshot or DOM-level regression coverage for the React implementation before replacement.
- Cancellation is wired end-to-end; no visual control may be rendered without a working backend action.
