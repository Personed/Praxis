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

- `components/shell/navigation-state.ts`, `components/sidebar-session-order.ts`, `components/code/lineFlash.ts`, and `components/question/questionPromptText.ts`: primary navigation normalization/settings restoration, session ordering and drag-move projection, editor line clamping, and localized app-authored question prompt copy with stale-main-copy passthrough. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/shell-state.cases.json` alongside the TypeScript renderer; localStorage persistence, editor timers, Base UI interaction, and React locale subscriptions remain host-bound.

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

- `components/question/QuestionCard.tsx` question-card draft selection: text/multi/single kind selection, recommended-option preference, first-option fallback, and empty multi/free-text drafts. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/question-card-draft.cases.json` alongside the TypeScript card; keyboard interaction, pagination, submission, and rendering remain host integration concerns.

- `features/composer` misc helpers: build/plan mode cycling, queued-prompt whitespace preview, and pickable-model availability/enabled/hidden-provider filtering. `modus-ui-contracts` validates this behavior against `apps/desktop/ui-contracts/agent/composer-misc.cases.json` alongside the TypeScript composer; editor state, model persistence, and picker rendering remain host integration concerns.

- `renderer/lib/uiIntl.ts`: narrow relative timestamps and compact ages across regional locales, including zero/negative clamping, minute/hour/day/week thresholds, day-capped relative output, grouping, and traditional versus simplified Chinese week presentation. `modus-ui-contracts` validates this behavior with ICU4X against `apps/desktop/ui-contracts/agent/ui-intl.cases.json` alongside the TypeScript renderer; locale discovery and React subscriptions remain host-bound.

## Acceptance checks for each migrated UI plugin

- No Electron or Node runtime import in renderer/plugin UI code.
- Same visible strings and locale coverage (`en`, `pt`, `zh`) unless a user-approved copy change exists.
- Same keyboard, focus, reduced-motion, and screen-reader behavior.
- Theme tokens only; no hard-coded light-only colors in integrated surfaces.
- Contract tests for every command/event consumed from Rust capabilities.
- Screenshot or DOM-level regression coverage for the React implementation before replacement.
- Cancellation is wired end-to-end; no visual control may be rendered without a working backend action.
