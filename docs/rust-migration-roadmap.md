# ROADMAP — Migração completa do Modus para Rust

Data da fotografia: 2026-12-03. Este documento consolida o plano backend/sidecar/Tauri e o plano renderer/UI/Dioxus. Os documentos detalhados de arquitetura continuam em `docs/tauri-migration.md`, `docs/architecture/agent-runtime-rust-migration.md` e `docs/rust-ui-migration.md`; este ROADMAP é a visão executiva e operacional unificada.

## 0. Diretriz vigente — Production Consolidation

Desde 2026-12-03, este roadmap de migração está subordinado a [`harness-production-consolidation.md`](./harness-production-consolidation.md) e à contabilização das 40 unidades em [`general-review-validation-coverage-matrix.md`](./general-review-validation-coverage-matrix.md#15-contabilização-das-40-unidades-diretriz-goal-2026-12-03). Novas fatias Rust shadow/parity-only, otimizações secundárias SQLite/EventStore e remoções sem relação direta com as remediações ficam suspensas. A migração Rust conta como progresso somente quando assume responsabilidades produtivas reais dentro do pipeline consolidado.

## 1. Objetivo e invariantes

Migrar o projeto completamente para Rust **sem redesign visual e sem alterar funcionalidades**. Toda funcionalidade deve virar um plugin modular; a aplicação final deve ser um host Rust/Tauri com plugins de serviço, runtime, agentes e UI.

Invariantes obrigatórias:

- Nenhuma mudança de comportamento visível, contrato IPC/evento, texto, layout ou semântica legada intencional durante a migração.
- Cada fatia migrada deve ser modular, testável e, quando possível, validada por fixtures de paridade TypeScript/Rust compartilhadas.
- O código TypeScript/React existente é a referência comportamental até ser removido.
- Rust deve assumir propriedade real de estado/escrita; proxies que só repassam chamadas ao sidecar não contam como migração final.
- Estado vivo compartilhado não pode ser dividido entre Node e Rust. Quando um domínio depende de registry/promises/timers/pi SDK em memória, primeiro criamos fundações puras ou um protocolo/worker boundary seguro.
- Otimizações são permitidas e desejadas quando preservam comportamento: streaming, concorrência segura, limites de memória, menos round-trips, transações SQLite corretas e menor acoplamento.
- Merge só com CI real verde. Kody/OpenRouter e rate-limit externo de build da Vercel são exceções explicitamente aprovadas; falhas reais de código, typecheck, testes, Biome ou plugin-containment não são ignoradas.

## 2. Arquitetura alvo

```text
Tauri 3 shell (janelas, packaging, integração nativa)
  └─ PluginHost + CapabilityRegistry (crates/modus-plugin-core)
       ├─ plugins de serviço Rust
       │    updater, appearance, settings, storage/db, workspaces, files,
       │    git, terminal/process, browser, notifications, automations,
       │    MCP, permissions, reviews, checkpoints, context, docs
       ├─ plugins de agente/runtime Rust
       │    agent-runtime, harness, memory, model registry/providers,
       │    tools, context, subagents, event pipeline
       └─ plugins de UI Rust/Dioxus/WASM
            shell, composer, activity/timeline, settings, diff, files,
            terminal, plan, agents, groups, browser/preview
```

O sidecar Node e o renderer React permanecem como camada de compatibilidade até que todas as capacidades consumidas por eles tenham equivalentes Rust validados.

## 3. Fases da migração

| Fase | Escopo | Status |
| --- | --- | --- |
| 0 | Electron → Tauri 3 com sidecar Node compatível | **Majoritariamente concluída** |
| 1 | Plugin core Rust e serviços shell-owned | **Concluída em produção para as primeiras capacidades** |
| 2 | Serviços sidecar em fatias verticais seguras | **Em andamento avançado** |
| 3 | Fundações puras do agent runtime em Rust | **Em andamento avançado** |
| 4 | Domínios vivos: pi runtime, model registry, MCP, automations, terminal/process/browser | **Parcialmente fundamentados; migração completa ainda bloqueada por estado vivo** |
| 5 | Renderer React → contratos Rust + componentes Dioxus | **Em andamento avançado** |
| 6 | Plugins Dioxus reais substituindo superfícies React | **Próxima grande etapa da UI** |
| 7 | Remoção do sidecar/TypeScript compatibility layer | **Não iniciada; depende das fases 2-6** |
| 8 | Hardening final, performance, packaging e QA multiplataforma | **Em andamento contínuo, não final** |

## 4. O que já foi feito

### 4.1 Shell Tauri, plugin host e capacidades nativas

Já está em main:

- Scaffold Tauri 3 (`apps/desktop/src-tauri`) integrado ao workspace Cargo e ao build do desktop.
- `crates/modus-plugin-core` com manifests, trust levels, capabilities, providers, dependências semver, fallback multi-provider, quarentena, lifecycle, provenance e rollback de load.
- Updater como plugin Rust de produção, incluindo estado, check/install/dismiss/restart/open-release, restore snapshot e eventos compatíveis.
- UI language como plugin Rust: preferência, locale do sistema, evento live e primeira frame sem flash.
- Appearance como plugin Rust: `appearance.json`, tema/transparência, probes de acessibilidade, eventos e material nativo da janela.
- Window controls/informações de shell, incluindo controles customizados e canais de estado.
- Clipboard/dialog de imagem, abertura de arquivos, previews binários, métricas de startup, abertura de configurações e ações nativas de abrir/revelar.
- Workspace recents/opening/ensure-chats/pin/rename/reveal e seleção/abertura de workspaces em Rust, mantendo contratos do renderer.
- Remote browser/sidecar compatibility, transport WS, sentinel de `undefined`, shell services, CSP e bootstrap parity hardening.

### 4.2 Serviços backend/sidecar já migrados ou parcialmente migrados

Já está em main em fatias verticais com contrato preservado:

- Workspaces/files: list/read/write com containment, symlink ordering, binary detection, limites, escrita atômica e eventos coordenados.
- Git/diff: queries read-only, branches/log/is-repository/checkout, patch de arquivo, review summary, stats, stage/unstage/discard, init, commit/push orchestration e revisões de workspace por run.
- Agents/sessions: listagens ativas/arquivadas, archive/restore/pin/rename, open-chat, archive workspace chats, histórico de runs e páginas de eventos.
- Checkpoints: listagem e restore com snapshots/index temporário, backup, worktree restoration e rejeição de projeto movido.
- Reviews: histórico `review:list`.
- Automations: list/get/history, create/update/delete/set-enabled e `next-occurrence`; scheduler/run-now/stop ainda não migrados.
- MCP: entrada raw, lookup de config, escritores seguros de `mcp.json`, locking e correção de corridas cross-process; conexões vivas continuam TypeScript.
- Models: fundação `modus-model-registry`, leitura de config de providers customizados e `model:provider-connection-methods` com probe read-only apenas para fatos vivos.
- Permissions: histórico de decisões, modos de aprovação e ask-missing-target; decisões live continuam no broker TypeScript.
- Rules, skills, subagent settings, docs sources, groups migration notices/transcripts, browser recents, context search, personalization e config openers em plugins Rust.
- Fundação pura de browser portada para `crates/modus-browser-core`: locale/Accept-Language/search URL, URL/navigation security helpers e normalização de upsert/recents com fixtures TS/Rust; ainda sem rotear IPC ou mover estado vivo.
- Fundação pura de permissions portada para `crates/modus-permission-core`: normalização de cwd/target, chaves/mode resolution, validação/downgrade de workspace grants, suffix de negação e envelopes/lookup inputs com fixtures TS/Rust; brokers, timers, SQLite e IPC continuam TypeScript.
- Fundação pura de MCP portada para `crates/modus-mcp-core`: parsing/interpolação de config, paths/precedência, canonicalização/fingerprint/trust key byte-exact com host explícito, decisão de trust shadow, nomes de tools, truncamento UTF-8, schemas/projeções de content/tool, validação IPC de cwd/config/approve/upsert, reducer de snapshots de configuração e ports estruturais de `path.join`/`path.resolve` posix/win32 com fixtures/diferenciais TS/Rust; clients/processos/transports/conexões vivas/IPC roteado/activation de trust continuam TypeScript ou bloqueados por collation.
- Fundação pura de writers/config de model providers portada para `crates/modus-model-registry`: sanitização/validação de provider/model inputs, header fingerprint stripping, compat serialization, mutations/migration de `models.json`, read-back config e valores de escrita provider/model com fixtures TS/Rust; registry vivo, OAuth, probes, IPC e writers reais de disco continuam TypeScript.
- Fundação pura de OAuth/credenciais de model providers portada para `crates/modus-model-registry`: token response parsing/expiry com `now` explícito, projections/compare/refresh-race decisions, remoção condicional de credenciais rejeitadas e redaction/filtering de secrets com fixtures TS/Rust; sign-in/refresh/probes/networking/writers/IPC continuam TypeScript.
- Terminal: facade IPC no plugin Rust, grid/runtime/registry/shadow em `crates/modus-terminal-core`, shadow de eventos com filtro server-side, adapter `modus-terminal-runtime` para `pty-host`, fundação reverse-RPC loopback, serviço vivo/concorrente Rust com `run/read/list/write/kill/remove/resize`, projeção ordenada de efeitos, scheduler de persistência, output store, dispatcher serializado, composition/bind do effect owner, adaptador Tauri, costura reverse-tools, ativação Windows-first do Rust owner, override explícito `MODUS_TERMINAL_OWNER=rust`, opt-out `MODUS_TERMINAL_OWNER=legacy`, fallback por plataforma com diagnóstico bounded para valores inválidos, lazy startup, correção da sincronização inicial do lifecycle, retry após falha inicial de reverse-RPC e observabilidade bounded de rotas/lifecycle/persistência/reconnect/PTY host já mergeados; macOS/Linux ainda preservam o sidecar/TypeScript como owner até rollout validation específica de Rust-owner. Smoke macOS local packaged já confirmou launch/frameless UI, ONNX, navegação passiva lazy, first-terminal legacy e primeiro terminal Rust-owner opt-in (`MODUS_TERMINAL_OWNER=rust`) com `route=rust-reverse operation=run`, dois comandos bem-sucedidos, um único `pty-host`, lifecycle publication e cleanup completo; essa evidência ainda é de build local anterior a #790/#784 e não substitui validação packaged independente nem autoriza rollout macOS por default.
- Automações: active lease/admission ledger puro, fixtures compartilhadas, capability shadow, boundary harness, execution conductor shadow, stop-plan/cancel shadow, reverse runtime contract, conductor orchestrator, publication bridge e scheduler tick owner strict pure/unrouted mergeados; scheduler/run-now/stop, handoff/recovery e caller production continuam TypeScript.
- Managed processes: mapeamento puro terminal/app para processos gerenciados e projeção cross-source preservando terminals-antes-de-apps antes do sort estável mergeados em `modus-processes-core`; facade/IPC/eventos production continuam TypeScript.
- Fundação pura de REA portada para `crates/modus-rea-core`: owner keys, safe environment explícita, normalização/paginação/admissão de catálogo e chamadas, result truncation/json byte length, versões Node, settings e supervisor path com fixtures TS/Rust; workers/processes/locks/sessões/IPC continuam TypeScript.
- Correções estruturais importantes: transações `BEGIN IMMEDIATE`, compare/replan em SQLite, escritas in-place onde necessário para preservar symlink/ownership semantics, e eliminação de corridas cross-process.

### 4.3 Fundações puras do agent runtime já portadas para Rust

`crates/modus-agent-runtime` já contém implementações puras, ainda não roteadas como runtime vivo, com paridade TypeScript/Rust:

- `event_normalizer`: eventos pi → `AgentEvent`, IDs fallback, tool ended, UTF-16 e deadlines.
- `turn_model`: seleção/resolução de modelos por turno.
- `tool_filter`, `tool_registry`, `active_tool_resolution`: exposição grow-only, perfis, capacidades, allowlists MCP, RERANK-03 e limites read-only.
- `shell_command`: classificação de risco bash/terminal, incluindo semântica legada de regex.
- `prompt_queue`: identidade/ordem/estado do ledger de prompts.
- `orphan_reconciliation`, `turn_lane`, `run_cancellation`, `turn_activity`, `turn_boundary`, `plan_build_admission`, `run_finalization`: decisões de lifecycle/admissão/cancelamento/finalização.
- Finalização de turnos/runs: contadores de turn lanes, classificação inicial de outcome terminal, atribuição PlanBuild, metadata de resposta, gates de continuation pós-prompt, composição de payloads terminais/companions, reemissão QA após restore, admissão lazy de capture turn-end e projeção `settledRunChangeScope`/`settled_run_change_scope`, todos strict pure/unrouted.
- `stream_event_projection`: imagens, erro terminal do assistant, context usage, projeções/persistência/busy de subagentes e escaping XML-ish.
- `subagent_prompt` em validação/merge: composição exata do prompt model-facing de subagentes.
- `js`: semântica JavaScript necessária para paridade (`String`, números, JSON, whitespace, truthiness, UTF-16).

Estas fundações são pré-requisitos verificados; elas **ainda não significam** que `agent:prompt` ou o pi runtime vivo estejam em Rust.

### 4.4 Model registry e provider foundations

Já está em main:

- `crates/modus-model-registry` com validação de catálogo v2, guarda de catálogo antigo, normalizadores de providers customizados, headers, thinking levels, input kinds, cost, ordering/enablement e parsers de limites OpenRouter/DeepSeek.
- Montagem `assemble_registry` comparada com um pi registry real por fixtures.
- Leitura/parsing de `models.json`, templates de config (`$NAME`, `${NAME}`, `$$`, `$!`, `!command`) e auth status de `auth.json` sem ownership de escrita.
- Canal `model:provider-connection-methods` migrado com probe read-only limitado ao registry vivo.
- Projeção pura de thinking-state portada para `crates/modus-model-registry` com fixtures de paridade TypeScript/Rust; ainda sem rotear IPC ou mover live state/writers.
- Parser puro de rate limits do Codex portado para Rust com fixtures de paridade, ainda sem caller production.

### 4.5 UI, contratos compartilhados e Dioxus

Já está em main segundo a frente UI:

- Base `modus-ui-contracts` e `modus-ui-kit`, com fixtures compartilhadas TypeScript/Rust e testes `dioxus-ssr`.
- Novo design/paleta, BoopFace, home ASCII/background, Composer redesenhado, Dictation Dune e correções de confirmações preservando comportamento.
- Portados/modularizados em contratos Rust ou Dioxus SSR: provider form/catalog, model picker/grouping, settings layout/nav/simple pieces, files panel, conversation leaves, composer chrome/input models, shell layout, activity panel chrome, agent status indicators, diff targets/commit decorations/change tree/inline diff, motion/resize contracts, streaming indexing, session scroll/group errors/drag geometry, plan status/criterion evidence, branch menu, member labels, mentions, update toast/provider logo/UI state utilities, agent event history/autoscroll e terminal output/helpers.
- Componentes/primitivas Dioxus SSR relevantes: shell/layout (`AppShell`, `AppRail`, `AppSidebar`, `ContextSidebar`, `MainSurface`, `TopBar`, `NavRail`), run card/activity, chat primitives, suggestions, tooltip/panel/select frames, citations/menu rows e copy catalogs localizados.
- PRs representativas mergeadas pela frente UI: #623, #625-627, #630, #632, #634-635, #638, #642, #644, #646, #648, #650, #652, #654 e #656, além dos batches #582/#590/#604/#615. A raiz `crates/modus-ui-contracts/src/lib.rs` já foi reduzida a módulos/re-exports na batch UI seguinte em preparação, sem implementações inline restantes.

### 4.6 Processo, CI e coordenação já estabelecidos

- Fluxo de merge com SHA exato validado em protected main.
- Coordenação de janelas entre backend e UI para evitar invalidar CI por rebases cruzados.
- Matriz CI cobrindo typecheck/test/biome, Rust plugin core, UI contracts, Dioxus UI kit, plugin containment em Ubuntu/macOS/Windows, terminal core, PTY cancellation, REA supervisor, sandbox probe e verifier-first regressions.
- Correções repetidas de parity gaps: `undefined` vs `null`, ordem de closures lazy, JavaScript trim/UTF-16, key order, semântica regex e wire JSON.

## 5. Em andamento neste momento

| Item | Estado |
| --- | --- |
| Terminal [PR #727](https://github.com/Personed/Praxis/pull/727) | **Mergeada** no SHA exato `87f8d2f8` após CI real verde e smoke terminal curto PASS. |
| Terminal reverse-tools [PR #733](https://github.com/Personed/Praxis/pull/733) | **Mergeada** no SHA exato `5e8c879d` após CI real verde e smoke do caminho default sem reverse env; `terminal.render` e kill boolean estão disponíveis apenas quando `MODUS_TERMINAL_REVERSE_*` existir. |
| Automações reverse runtime contract [PR #730](https://github.com/Personed/Praxis/pull/730) | **Mergeada**: contratos/fixtures pure/unrouted das primitivas Node `create/prompt/abort/dispose/listRuns` e eventos. |
| Automações conductor orchestrator [PR #731](https://github.com/Personed/Praxis/pull/731) | **Mergeada**: adapters/fixtures pure/unrouted traduzindo resultados/eventos reverse-runtime em operações do ledger/conductor. |
| Automações publication bridge [PR #734](https://github.com/Personed/Praxis/pull/734) | **Mergeada**: mapeamento pure/unrouted das decisões/publish do conductor para payloads exatos `automation:event`/`execution-changed`. |
| Automações scheduler tick [PR #735](https://github.com/Personed/Praxis/pull/735) | **Mergeada**: scheduler tick owner strict pure/unrouted com plano de scan/admit/lease/wake/window/stop; sem timers reais ou caller production. |
| Automações ownership handoff [PR #737](https://github.com/Personed/Praxis/pull/737) | **Mergeada** no SHA exato `83500b5`: fixtures/adapters strict pure/unrouted para acquire/standby/takeover, heartbeat, fencing, barrier de handoff e stale-owner shutdown, com `automationSessionId` separado de `executionId`. |
| Automações handoff/recovery [PR #740](https://github.com/Personed/Praxis/pull/740) | **Mergeada** no SHA exato `fd6a4cf`: validação reverse-handoff pure/unrouted endurecida para envelopes de correlação/idempotência, ainda sem transporte, timers, runtime ou caller production. |
| Checkpoints Unicode [PR #732](https://github.com/Personed/Praxis/pull/732) | **Mergeada** no SHA exato `e65d292` após CI real verde e smoke focal checkpoint/restore PASS. |
| Managed processes [PR #728](https://github.com/Personed/Praxis/pull/728) | **Mergeada**: projeção cross-source pure/unrouted em `modus-processes-core` preservando terminals-antes-de-apps antes do sort estável. |
| Managed-process async facade [PR #736](https://github.com/Personed/Praxis/pull/736) | **Mergeada** no SHA exato `6ae7ac1` após CI real verde e smoke default PASS; `listManagedProcesses` é async/reverse-aware apenas com `MODUS_TERMINAL_REVERSE_*` e preserva o edge behavior atual de kill. |
| Terminal lifecycle bridge [PR #738](https://github.com/Personed/Praxis/pull/738) | **Mergeada** no SHA exato `355f69a`: geração coarse pós-sink e long-poll unary `terminal.lifecycle_events` env-gated/shadow para invalidar `managed-process-bus`; sem ativação production. |
| Checkpoints [PR #729](https://github.com/Personed/Praxis/pull/729) | **Mergeada**: paridade case-insensitive Windows e logging de erro de restore; o reteste válido passou e mostrou que as falhas anteriores eram artefato do timeout de 4s da confirmação, não bug backend. |
| UX hardening separado | Duas decisões visíveis aguardam alinhamento e não bloqueiam migração: `Stop` virar `Run now` sob o cursor e a confirmação de checkpoint desarmar invisivelmente após 4s. |
| Sugestões de prompt [PR #742](https://github.com/Personed/Praxis/pull/742) | **Mergeada** no SHA exato `1fd6c718`: home sem chips estáticos e sugestões contextuais na conversa geradas pelo modelo, com snapshot por run/cursor, cache terminal e proteção contra corrida; E2E focal final PASS. |
| Ativação reverse terminal [PR #741](https://github.com/Personed/Praxis/pull/741) | **Mergeada** no SHA exato `5f9023f6` após CI real verde e E2E focal reverse terminal PASS: wiring opt-in `MODUS_TERMINAL_OWNER=rust`, lifecycle bridge eager, shutdown correto, `terminal.summarize`, busca/chip `@terminal` e reverse `terminal.render` por transcript vivo sem wrapping/staleness. |
| Release 0.1.22 [PR #743](https://github.com/Personed/Praxis/pull/743)/[PR #749](https://github.com/Personed/Praxis/pull/749)/[PR #750](https://github.com/Personed/Praxis/pull/750)/[PR #753](https://github.com/Personed/Praxis/pull/753) | **Publicada como latest**: tag congelada em `5fc42deb`; artifact-centric PASS, runtime Windows `--updated /S --force-run` PASS, packaged launch sem console Node, migração seletiva de estado Electron→Tauri comprovada por sentinel SQLite e cleanup seletivo do payload Electron validado. URL: https://github.com/Personed/Praxis/releases/tag/v0.1.22 |
| Model helpers [PR #746](https://github.com/Personed/Praxis/pull/746)/[PR #747](https://github.com/Personed/Praxis/pull/747)/[PR #752](https://github.com/Personed/Praxis/pull/752) | **Mergeadas**: `modelToId`/`splitModelId` em `29ec60c4`; `mergeNativeProviderMetadata` em `ab38c442`; projeção pura/unrouted `modelToInfo` em `87928882`, todas com CI real verde. |
| Sidebar/Thread Summary [PR #748](https://github.com/Personed/Praxis/pull/748) | **Mergeada** no SHA exato `54e2e5a3` após CI real verde e E2E focal PASS: sidebar com busca/grupos, Thread Summary renderer-only, jump-to-message com scroll/highlight, regenerate ausente nesta V1 |
| Terminal lazy owner [PR #751](https://github.com/Personed/Praxis/pull/751) | **Mergeada** no SHA exato `37ec3f2b` após CI real 16/16 verde e reteste E2E PASS: reverse server/coordenadas continuam eager, PTY host inicia só no primeiro uso vivo e a navegação passiva do `TerminalPanel` não cria shells default |
| UX Thought/Praxis [PR #755](https://github.com/Personed/Praxis/pull/755) | **Mergeada** no SHA exato `2a464a45` após CI real 16/16 verde e gate visual Windows PASS: Thought do anexo com streaming real/duração/collapse/scroll pinado no tail e fades dinâmicos, Thread Summary removido, resposta do agente usando largura disponível, prompt do usuário limitado e branding visível Praxis/laranja. `productName`, identifiers, install/userData paths e asset names ficam para follow-up release/migration dedicado. |
| Terminal lifecycle sync [PR #757](https://github.com/Personed/Praxis/pull/757) | **Mergeada** no SHA exato `62ce1d6a`: invalidação inicial idempotente fecha a corrida do primeiro cursor do lifecycle bridge sem alterar rotas/default. |
| Terminal host lookup lazy [PR #758](https://github.com/Personed/Praxis/pull/758) | **Mergeada** no SHA exato `ef3ab409`: resolução do PTY host adiada até o primeiro uso vivo, evitando falha de startup quando nenhum terminal foi criado. |
| Model usability helpers [PR #759](https://github.com/Personed/Praxis/pull/759) | **Mergeada** no SHA exato `e9377f37`: `getDefaultModelId`/`isUsableModelId` portados como fundação pure/unrouted com fixtures TS/Rust, sem reescrever callsites. |
| Terminal rollout observability [PR #760](https://github.com/Personed/Praxis/pull/760) | **Mergeada** no SHA exato `6f60ec19`: contadores/logs bounded de rotas `rust-reverse`/`legacy-ts`, lifecycle/publicação e oracle event-vs-poll; E2E de rotas/lifecycle PASS em `6f60ec19`, sem payload/dados sensíveis nem mudança de comportamento. |
| Terminal persistence observability [PR #761](https://github.com/Personed/Praxis/pull/761) | **Mergeada** no SHA exato `c6ac8bc6`: flush/persistência `terminal_outputs` por throttle/exit/removal/shutdown e falha/reconnect reverse com resultado real SQLite, somente metadados bounded. |
| Reverse reconnect recovery [PR #762](https://github.com/Personed/Praxis/pull/762) | **Mergeada** no SHA exato `534fca3f`: falha inicial de conexão reverse não deixa `connectPromise` rejeitado permanentemente; nova invocação tenta nova conexão, com teste falha-inicial→sucesso posterior. |
| PTY host rollout diagnostics [PR #763](https://github.com/Personed/Praxis/pull/763) | **Mergeada** no SHA exato `a55298dc`: diagnóstico bounded de ativação/resolução/spawn do PTY host por origem/plataforma/packaged/error-kind e confirmação lazy, sem paths/ids/tokens/output/comando/cwd. |
| Terminal Unicode input [PR #764](https://github.com/Personed/Praxis/pull/764)/[PR #765](https://github.com/Personed/Praxis/pull/765) | **Mergeadas** nos SHAs exatos `e0ac1743`/`3f0498e5`: estado do rollout atualizado e input UTF-16 batching/sanitização de surrogate pairs antes do JSON reverse, com reteste Unicode/renderer PASS. |
| Sidebar Liquid Glass [PR #766](https://github.com/Personed/Praxis/pull/766) | **Mergeada** no SHA exato `be4bab50` após CI real verde e gate visual focal PASS: rail flutuante/colapsável com controle explícito, labels flutuantes, empty search, seleção compartilhada, material glass/reduced-motion conforme referência. |
| SQLite approval concurrency [PR #767](https://github.com/Personed/Praxis/pull/767) | **Mergeada** no SHA exato `68b77887`: busy timeout compatível entre writers TS/Rust e pending permission registry retry-safe; regressão reversa passou sem `database is locked`. |
| Terminal rollout Windows-first [PR #768](https://github.com/Personed/Praxis/pull/768) | **Mergeada** no SHA exato `50655101` após CI real 16/16 verde e matriz E2E RT-ENV-01..04 PASS: Windows x64 usa Rust owner por default, `legacy` é opt-out, overrides inválidos caem no default com diagnóstico bounded e paths packaged/dev corrigidos. |
| Agent event folding [PR #769](https://github.com/Personed/Praxis/pull/769)/[PR #770](https://github.com/Personed/Praxis/pull/770) | **Mergeadas** nos SHAs exatos `dbc59b80`/`34728747`: tool lifecycle não colapsa chamadas distintas no mesmo run e `permission.resolved` é terminal independentemente da ordenação de hidratação; reteste E2E write+kill/remount PASS sem reaparecimento do ApprovalPanel. |
| Release 0.1.23 [PR #771](https://github.com/Personed/Praxis/pull/771) | **Publicada como latest** em https://github.com/Personed/Praxis/releases/tag/v0.1.23 após aprovação explícita do usuário: tag `62964b64`, 22 assets, updater feeds públicos byte-validados e runtime/updater Windows PASS antes da publicação. |
| Turn lane counters [PR #772](https://github.com/Personed/Praxis/pull/772) | **Mergeada** no SHA exato `7c078dbf`: lifecycle pure/unrouted de holders/waiters das turn lanes em `modus-agent-runtime`, com fixtures TS/Rust e sem routing production. |
| Model catalog refresh [PR #773](https://github.com/Personed/Praxis/pull/773)/[PR #775](https://github.com/Personed/Praxis/pull/775) | **Mergeadas** nos SHAs exatos `db6dd159`/`18a39c2e`: freshness/retry-status/backoff portados pure/unrouted com fixtures TS/Rust, seguidos de bugfix isolado para fail-fast real em status não retryable. |
| Run terminal outcome [PR #776](https://github.com/Personed/Praxis/pull/776) | **Mergeada** no SHA exato `d9f38205`: classificação inicial pure/unrouted do resultado terminal do turn (`cancelled`, inativo, erro de modelo, candidato a completed ou falta de output), preservando probes lazy e sem routing production. |
| PlanBuild completion attribution [PR #777](https://github.com/Personed/Praxis/pull/777) | **Mergeada** no SHA exato `2caa70f8`: decisão `built`/`not_built` por diff atual, `fileCount`, `truncated` e interseção normalizada de source writes × changed paths, com fixtures TS/Rust e sem routing production. |
| Run response metadata [PR #778](https://github.com/Personed/Praxis/pull/778) | **Mergeada** no SHA exato `2c690515`: composição pure/unrouted de `runResponseMetadata`, incluindo `tokenUsage` somente quando já reportado e `responseModel` quando presente, sem alterar emissão/ordem. |
| Post-prompt continuation gates [PR #780](https://github.com/Personed/Praxis/pull/780) | **Mergeada** no SHA exato `3a5aeeb0`: continuação após threshold compaction e admissão/razão da primeira continuation QA/todo portadas strict pure/unrouted, preservando lazy reads e QA ordering. |
| Terminal finalization payloads [PR #781](https://github.com/Personed/Praxis/pull/781)/[PR #782](https://github.com/Personed/Praxis/pull/782) | **Mergeadas** nos SHAs exatos `1b82940b`/`22f5f4e6`: composição pure/unrouted de `run.completed`/`run.failed` com `deliveryUncertain`, reemissão QA após restore e payloads companions `run.cancelled`/`runtime.error`, sem routing production. |
| macOS appearance probe [PR #783](https://github.com/Personed/Praxis/pull/783) | **Mergeada** no SHA exato `b74600d0`: probe `defaults` deixa de emitir spam em light mode e trata ausência de `AppleInterfaceStyle` como light, preservando fallback dark para erros inesperados. |
| Turn-end capture admission [PR #788](https://github.com/Personed/Praxis/pull/788) | **Mergeada** no SHA exato `44831ec4`: admissão lazy strict pure/unrouted de capture em turn-end, preservando short-circuit e leitura persistida somente quando necessária. |
| macOS ONNX dylib [PR #786](https://github.com/Personed/Praxis/pull/786) | **Mergeada** no SHA exato `d07574c1`: resolução macOS aceita exact/major/versioned `libonnxruntime` com comparação numérica e rejeição estrita; probe focal em layout de bundle simulado passou sem stderr. |
| Settled run change scope [PR #790](https://github.com/Personed/Praxis/pull/790) | **Mergeada** no SHA exato `9bea63c5`: projeção pure/unrouted `settledRunChangeScope`/`settled_run_change_scope` para `changedScopeKnown`/`changedPaths`, removendo duplicação exata em três pontos de finalização sem routing production. |
| Home composer popup layering [PR #784](https://github.com/Personed/Praxis/pull/784) | **Mergeada** no SHA exato `8bc635c5` após CI real 14/14 verde e evidência visual independente: correção de overflow/z-index/opacidade da Home composer/popups, sem alteração funcional. |
| Sidebar actions/thought grouping [PR #787](https://github.com/Personed/Praxis/pull/787) | **Mergeada** no SHA exato `23365bb8`: refinamento visual/estrutural de sidebar, timeline e agrupamento de thoughts com evidência visual composicional e contratos Rust alinhados. |
| Conversation suggestion projections [PR #792](https://github.com/Personed/Praxis/pull/792) | **Mergeada** no SHA exato `820a8b76`: projeções pure/unrouted de transcript/prompt/parse das sugestões contextuais em Rust, mantendo geração, timeout e abort no TypeScript. |
| Reverse endpoint parsing [PR #793](https://github.com/Personed/Praxis/pull/793) | **Mergeada** no SHA exato `5a4beef6`: parsing puro/unrouted de endpoint reverse com paridade estrita de `Number` JS, incluindo radix, sinais e whitespace Unicode. |
| Platform process parsers [PR #794](https://github.com/Personed/Praxis/pull/794) | **Mergeada** no SHA exato `053633b1`: parsers pure/unrouted de processos Windows/Unix em `modus-processes-core` com fixtures compartilhadas. |
| Model provider IPC validation [PR #795](https://github.com/Personed/Praxis/pull/795) | **Mergeada** no SHA exato `0756c3c3`: validação/normalização pure/unrouted de schemas de auth/provider e limites Codex em `modus-model-registry`, com paridade Zod/JS e sem routing/writers. |
| Provider config IPC validation [PR #796](https://github.com/Personed/Praxis/pull/796) | **Mergeada** no SHA exato `547bbd54`: validação/normalização pure/unrouted de `setProviderModelsEnabledSchema` e `configureProviderSchema` em `modus-model-registry`, preservando trim, strict/strip object semantics e ordens Zod/JS. |
| Update model config validation [PR #797](https://github.com/Personed/Praxis/pull/797) | **Mergeada** pela cadeia exata `cc6016da`: validação/normalização pure/unrouted de `updateModelConfigSchema` em `modus-model-registry`, com enum/boolean/int ranges e ordens Zod/JS. |
| Remaining model/provider IPC validation [PR #798](https://github.com/Personed/Praxis/pull/798) | **Mergeada** no SHA exato `cc6016da`: validação pure/unrouted dos scalars/no-input e schemas `upsertCustomProvider`/`testCustomProvider`, incluindo `.url()`, records/partialRecord, nested error ordering e canonicalização recursiva de integer-like keys JS. |
| MCP IPC validation [PR #799](https://github.com/Personed/Praxis/pull/799) | **Mergeada** no SHA exato `fcbf769e`: validação/normalização pure/unrouted de cwd/config files/approve/upsert MCP em `modus-mcp-core`, incluindo strict/strip objects, regex/fingerprint, trim JS, key ordering, refinements command/url e omissão Zod-equivalente de `__proto__` em records. |
| MCP record prototype key validation [PR #800](https://github.com/Personed/Praxis/pull/800) | **Mergeada** no SHA exato `6626eafe`: bugfix production isolado em `zod_string_record` para omitir own `__proto__` antes de validar qualquer tipo, alinhando `env`/`headers` ao comportamento Zod/JSON.parse sem persistir a chave. |
| MCP config snapshot reducer [PR #801](https://github.com/Personed/Praxis/pull/801) | **Mergeada** no SHA exato `9b5360ec`: reducer/composição pure/unrouted de snapshots MCP com estado explícito, stale ordering/tombstones/default `cwd` e port estrutural de `path.posix.join`/`path.win32.join`; diferencial incluiu corpus fixtureado e fuzz determinístico Rust-vs-Node sem diffs. |
| MCP trust decision shadow [PR #803](https://github.com/Personed/Praxis/pull/803) | **Mergeada** no SHA exato `385e4621`: parsing/validação de trust rows e decisão `readMcpTrust` pure/unrouted com estado explícito, cobrindo user-owned global config, fingerprint stale, allowlist armazenada e ausência de mutation/DB/routing. |
| Node path reserved-device edge cases [PR #804](https://github.com/Personed/Praxis/pull/804) | **Mergeada** no SHA exato `28ab51a7`: correção isolada de nomes reservados com sufixos/prefixos Unicode no port `path.win32.join`, com diferencial Windows focal sem divergências. |
| Node path resolve semantics [PR #805](https://github.com/Personed/Praxis/pull/805) | **Mergeada** no SHA exato `db61c327`: `node_resolve(platform,cwd,drive_cwds,parts)` strict pure/unrouted, com cwd host-válido explícito, drive-cwds documentados como modelo source-derived e diferencial nativo Node em POSIX/Windows. |
| MCP canonical fingerprint structure [PR #806](https://github.com/Personed/Praxis/pull/806) | **Mergeada** no SHA exato `d0f76dbf`: canonical JSON/fingerprint/trust key byte-exact strict pure/unrouted com enumeração JS explícita, integer-like keys, UTF-16 allowlist sort, omissão de `cwd` undefined e paths `node_resolve`; collation permanece hard boundary sem implementation production. |
| ICU collation validation harness [PR #808](https://github.com/Personed/Praxis/pull/808) | **Mergeada** no SHA exato `c0559e4c`: crate/harness `modus-icu-collator` strict validation-only/unrouted com ICU4C 78.3 estático, zero-diff collation/canonical shadow em Linux/macOS/Windows e prova Windows sem DLL ICU externa. Activation/routing/trust production permanecem bloqueados para PR separada. |
| Run Card flutuante de to-dos [PR #809](https://github.com/Personed/Praxis/pull/809) | **Mergeada** no SHA exato `46b0a7a0`: painel expandido de to-dos substituído por Run Card compacto fora do composer, incluindo estado blocked explícito. |
| RERANK cold-path [PR #810](https://github.com/Personed/Praxis/pull/810) | **Mergeada** no SHA exato `33e6c1b3`: worker Rust de tool-filter passa a emitir/flushar `not-ready` antes de embedding cold, alinhando o protocolo ao worker JS. |
| SQLite agent indexes [PR #811](https://github.com/Personed/Praxis/pull/811) | **Mergeada** no SHA exato `e4055078`: índices iniciais de `agent_events`/`agent_runs` para cursores/session/type/status, com cobertura de query plan; benchmark/EXPLAIN matrix completa segue pendente. |
| Rust workspace compile coverage [PR #812](https://github.com/Personed/Praxis/pull/812) | **Mergeada** no SHA exato `2f83314b`: CI passa a executar `cargo check --locked --workspace --exclude modus-icu-collator` em Ubuntu, cobrindo `apps/desktop/src-tauri` e crates production-linked; ICU segue na matrix dedicada, all-targets foi posteriormente mergeado em #839 e testes broader/cross-platform continuam follow-ups. |
| Delivery cancelled terminal [PR #813](https://github.com/Personed/Praxis/pull/813) | **Mergeada** no SHA exato `4b8b6894`: `cancelled` deixa de ser `todo_incomplete` em delivery acceptance, com paridade TypeScript/Rust e fixtures explícitas; `pending`/`in_progress` continuam incompletos e `blocked` continua bloqueado. |
| PlanBuild QA ordering [PR #814](https://github.com/Personed/Praxis/pull/814) | **Mergeada** no SHA exato `20b62e51`: failure paths aguardam `emitHarnessQA` antes do terminal e PlanBuild só vira `built` quando há diff atribuído mais prova QA aceitável (`required` somente `passed`; optional `passed`/`not_required`), com paridade TypeScript/Rust. |
| TaskState read-only invalidation [PR #816](https://github.com/Personed/Praxis/pull/816) | **Mergeada** no SHA exato `69659f09`: tools com capacidades read/network/vazias não invalidam critérios/evidência; write/shell/process e desconhecidas continuam fail-closed, com ação dinâmica de `browser_tabs` e paridade TypeScript/Rust. Comandos shell read-only continuam residual conservador. |
| Orphan unstarted runs [PR #817](https://github.com/Personed/Praxis/pull/817) | **Mergeada** no SHA exato `0176356d`: rows `running` persistidas sem `run.started` são fechadas na reconciliação sem inventar lifecycle terminal, desbloqueando sessões após crash entre criação da row e primeira boundary. |
| Repeat guard live tools/cycles [PR #820](https://github.com/Personed/Praxis/pull/820) | **Mergeada** no SHA exato `147133f3`: whitelist passa a usar os nomes reais das tools read-only Pi/Praxis e ciclos alternados A-B-A-B são detectados apenas com progresso inalterado e evidência repetida; flags permanecem desligadas e ciclos mistos read/write usam threshold estrito. |
| QA Cargo verifier [PR #821](https://github.com/Personed/Praxis/pull/821) | **Mergeada** no SHA exato `01c75e0`: QA verifier-first reconhece `cargo test/check/clippy/build` de forma fail-closed, sem overclaim de bare/scoped cargo, e corrige `tsc -p/--project` sem afetar `vitest --project/--config`. |
| Batch runtime hardening [PR #825](https://github.com/Personed/Praxis/pull/825) | **Mergeada** no SHA exato `99b4fc10`, substituindo #818/#823/#824: FailureBlacklist usa fingerprint estável `tree-v1` separado do HEAD do Project Model; inspeção Git read-only simples não invalida QA; spill evita auto-recursão e bounded failure para resultados acima do cap. |
| IntentGate verifiable outcomes [PR #827](https://github.com/Personed/Praxis/pull/827) | **Mergeada** no SHA exato `3b962c1f`: alvos únicos seguidos de outcomes curtos/verificáveis em inglês e PT-BR deixam de exigir esclarecimento; alvos ausentes e verbos abertos continuam clarify e destructive confirmation mantém precedência. |
| TaskClassifier PT-BR/Oracle advisory [PR #829](https://github.com/Personed/Praxis/pull/829) | **Mergeada** no SHA exato `3d6b8dfd`: sinais PT-BR de categorias/risco melhoram classificação; keyword isolada de Oracle vira advisory `suggest_oracle`, sem spawn automático, preservando low-confidence complex e failure/high-risk. |
| Spill cross-session quota/tombstones [PR #830](https://github.com/Personed/Praxis/pull/830) | **Mergeada** no SHA exato `314e71eb`: quota global não evicta silenciosamente spill de outra sessão com run ativo; eviction/expiry gravam tombstone explícito e retrieval devolve diagnóstico `expired`/`evicted`, com flags/UX desligadas. |
| QA pnpm exec wrapper [PR #828](https://github.com/Personed/Praxis/pull/828) | **Mergeada** no SHA exato `66c554a1`: somente `pnpm exec` para checks já reconhecidos é certificado; npm/yarn/bun falham fechado por contrato de download/execução inseguro. Probes comportamentais Corepack com warmup/snapshot provam missing executable sem download e forwarding de args/exit. |
| Observability insufficient data [PR #831](https://github.com/Personed/Praxis/pull/831) | **Mergeada** no SHA exato `611d86e7`: o scaffolding downstream passou a distinguir dados insuficientes de sucesso; posteriormente auditado como write-only e removido em #840, preservando lifecycle/session-token, producers, contadores/ring e flags desligadas. |
| QA zero-test/skipped-only evidence [PR #832](https://github.com/Personed/Praxis/pull/832) | **Mergeada** no SHA exato `c68243dd`: output zero-test ou skipped/todo/pending-only vira `unavailable`; `--passWithNoTests` exige evidência persistida de ao menos um teste executado, com `allowsNoTests` reidratado do snapshot real e ANSI CSI normalizado. |
| SQLite generated run/tool indexes [PR #833](https://github.com/Personed/Praxis/pull/833) | **Mergeada** no SHA exato `23814846`: `agent_events` ganha colunas virtuais geradas `run_id`/`tool_call_id` sem afinidade `TEXT` e índices compatíveis; benchmarks controlados mostraram lookups ~34-45× mais rápidos preservando equivalência numeric-vs-string e paginação rowid. |
| QA mypy verifier [PR #834](https://github.com/Personed/Praxis/pull/834) | **Mergeada** no SHA exato `85654bda`: `mypy .` vira typecheck full-project e `mypy <paths .py>` vira typecheck scoped, com flags/wrappers fail-closed e snapshot persistido; `ruff` não foi certificado porque `fix = true`/`fix-only = true` em config persistente pode mutar source. |
| SQLite tool-start lookup consolidation [PR #835](https://github.com/Personed/Praxis/pull/835) | **Mergeada** no SHA exato `5183ddd2`: `tool.ended` passa a compartilhar lookup/parse/validação do `tool.started` por serialização, com estado malformed fail-closed, avaliações config/source independentes e sem cache; `existingToolLifecycleEvent`/`getRunToolEvidence` não foram alterados. |
| QA output metadata privacy-safe [PR #837](https://github.com/Personed/Praxis/pull/837) | **Mergeada** no SHA exato `b9ecfa6f`: vitest/jest/mocha passam a produzir metadados tipados hidden/persistidos antes do spill, com capture states explícitos, fatos positivos somente em output completo e stripping/privacy/replay preservados; Go/pytest não foram ativados. |
| SQLite stream expansion tool-call index [PR #838](https://github.com/Personed/Praxis/pull/838) | **Mergeada** no SHA exato `7afc8035`: expansão de streams por `toolCallId` usa generated `tool_call_id` em TypeScript/Rust e índice `(session_id, tool_call_id, event_cursor)`, preservando `messageId` em `json_extract`, dynamic typing e malformed-as-NULL já existente. |
| Rust workspace all-targets CI [PR #839](https://github.com/Personed/Praxis/pull/839) | **Mergeada** no SHA exato `86e009ff`: compile coverage passa a `cargo check --locked --workspace --exclude modus-icu-collator --all-targets`, cobrindo testes/benches/exemplos sem acoplar ICU ao production graph. |
| Observability write-only prune [PR #840](https://github.com/Personed/Praxis/pull/840) | **Mergeada** no SHA exato `b4f00272`: remove downstream write-only sem consumo produtivo (`metrics-exporter`, `baseline-comparator`, `validation-gates`/`RollbackCoordinator`, health/alerts e tipo nunca emitido); lifecycle/session-token, producers, contadores/ring e `observability_turn_settle` permanecem. |
| SQLite unterminated run index [PR #841](https://github.com/Personed/Praxis/pull/841) | **Mergeada** no SHA exato `553aaa26`: reconciliação de runs unterminated usa generated `run_id` com equivalência exata; `listRunningAgentRunIdsMissingStart` permanece deliberadamente sem troca por causa da afinidade TEXT de `agent_runs.id`. |
| SQLite QA evidence indexes [PR #843](https://github.com/Personed/Praxis/pull/843) | **Mergeada** no SHA exato `a25a1ffc`: `getRunToolEvidence` usa generated `run_id`/`tool_call_id` em filtros e self-join, com equivalência dynamic typing e malformed-as-NULL explicitamente aceito; benchmark controlado mostrou grande redução de custo nas queries QA. |
| QA yarn exec wrapper [PR #844](https://github.com/Personed/Praxis/pull/844) | **Mergeada** no SHA exato `211dd340`: somente a forma canônica `yarn exec -- <check>` é certificada para checks já reconhecidos; npm/npx/bunx permanecem fail-closed e probes pinados Yarn 1/3/4 cobrem missing executable, script homônimo, forwarding e não mutação. |
| SQLite lifecycle run matching [PR #845](https://github.com/Personed/Praxis/pull/845) | **Mergeada** no SHA exato `c152ac3a`: comparações simétricas de lifecycle em `runRowsFrom` usam generated `run_id` em TS/Rust como consolidação/paridade de baixo risco, sem claim de ganho de performance porque o benchmark completo ficou em ruído. |
| Observability lifecycle-only prune [PR #846](https://github.com/Personed/Praxis/pull/846) | **Mergeada** no SHA exato `01d73f5d`: `HarnessObserver` fica reduzido a registry de lifetime/fencing; data plane write-only, métricas/ring/producers/telemetry opt-in e flag `MODUS_OBSERVABILITY` são removidos sem criar IPC/telemetria nova. |
| SQLite stream expansion message index [PR #847](https://github.com/Personed/Praxis/pull/847) | **Mergeada** no SHA exato `8b3ffc0d`: expansão de streams por `messageId` usa generated untyped `message_id` e índice `(session_id, message_id, event_cursor)` em TypeScript/Rust, com ALTER idempotente para bancos antigos; a auditoria controlada indicou melhoria de plano/latência, mas sem benchmark reproduzível mergeado, portanto não há claim quantitativo de speedup. |
| Harness kernel executionHistory prune [PR #849](https://github.com/Personed/Praxis/pull/849) | **Mergeada** no SHA exato `ad5576ec`: remove ring/history/metrics/clear e tipo `HookExecutionRecord` write-only do kernel, reescrevendo testes para assertions comportamentais; ordem, prioridade, erros, timeout e fencing de hooks permanecem inalterados. |
| SQLite residual message lookups [PR #850](https://github.com/Personed/Praxis/pull/850) | **Mergeada** no SHA exato `b047c427`: `runRowsFrom` e backfill de user prompts passam a reutilizar generated `message_id` já existente em TS/Rust, sem schema/coluna/índice novo; auditoria controlada mostrou melhoria de plano/latência e o CI expôs/corrigiu nondeterminismo do teste EXPLAIN com cardinalidade/`ANALYZE`. |
| Rust Tauri app tests CI [PR #851](https://github.com/Personed/Praxis/pull/851) | **Mergeada** no SHA exato `1ccac3c8`: o job existente `Rust workspace compile coverage` passa a executar `cargo test --locked -p app`, cobrindo 281 testes do crate Tauri production-active; identidade Git é definida apenas no passo CI porque testes de worktree criam commits reais. |
| QA output metadata obrigatória [PR #852](https://github.com/Personed/Praxis/pull/852) | **Mergeada** no SHA exato `4e149758`: tests sem `outputMetadata` passam a ser `unavailable` em vez de `passed` implícito; a branch legacy baseada em `event.output` foi removida porque nunca teve produtor production, mantendo parsers somente no capture-time. |
| Roadmap unificado | Este documento; atualizado após #849-#852, incluindo fechamento das auditorias runtime/harness, SQLite residual, QA terminal/bash e CI Rust app tests. |

## 6. O que precisa ser feito — backlog completo por domínio

### 6.1 Agent runtime e pi SDK — maior bloqueio estrutural

Ainda em TypeScript/Node porque dependem de estado vivo e promises dentro do processo:

- pi `AgentSession` por chat, provider streams, transcript JSONL e loop de execução.
- `agent:prompt`, abort, compact, set-model, cycle-model, queue list/remove, ensure/create/move/release/delete/archive, PlanBuild runtime e rollback.
- Filas internas do pi por identidade de objeto e promises de serialização (`turnLanes`, `preflightReservations`, `resumePromises`, `cancellingRuns`, `pendingIntentGates`). Os contadores/lifecycle das `turnLanes` já foram portados em fundação pure/unrouted, mas tail/promises e ownership vivo continuam TypeScript.
- Permission/question brokers com promises resolvidas por IPC.
- Harness hooks executados sincronamente dentro do pi loop.
- Event pipeline ordenado: subscribe → normalize → throttle/filter → persist SQLite → emit renderer.
- Subagent/background/REA trees, spawn/abort/dispose e live task state.

Ordem correta:

1. Terminar de extrair/portar decisões puras restantes e a composição lifecycle/event-order.
2. Criar um pi agent worker protocol através de `plugin-execution-protocol`: commands entram, eventos/hook requests saem.
3. Fazer o host Rust possuir turn lanes, run lifecycle, prompt queue ledger, event pipeline e permission/question brokers.
4. Migrar canais `agent:queue-*`, `permission:resolve`, `question:resolve` junto com os brokers.
5. Migrar lifecycle/turn channels quando o estado estiver inteiro no host Rust.
6. Portar harness hooks um a um.
7. Só então substituir o worker pi por loop/provider layer Rust nativo.

### 6.2 Model registry, providers e auth

Pendente:

- Registry vivo único consumido por runtime, reviews, subagents, automations, plan-build e agents IPC.
- Escritores de `auth.json`, `models.json` e `provider_configs`, incluindo `migrateCustomProviderRuntimeConfig`.
- OAuth login/refresh, callbacks, `getApiKeyAndHeaders`, comandos `!command` sob lock e in-flight sign-in state.
- Catalog refresh e eventos `model:catalog-changed` como ownership Rust.
- Teste real de custom providers preservando mensagens de erro dos drivers pi-ai.
- Replay de provider registrations de refreshs anteriores.
- Vertex ADC file check fora de inputs simulados.

Pré-requisito recomendado: um `model-registry` Rust plugin com locking compatível e bridge temporária read/write, antes de migrar canais que dependem de listas/auth derivadas.

### 6.3 MCP

Pendente:

- Activation production de `Utf16Collator`/collation/trust fingerprint. A crate/harness `modus-icu-collator` já existe strict validation-only/unrouted com ICU4C 78.3 estático e zero-diff multiplataforma, mas **não está linkada/routada**; antes de activation ainda são obrigatórios revisão de wiring, scan de artefato production completo, pin/alinhamento da runtime Node efetivamente distribuída, hardening operacional das provas Windows e decisão explícita sobre lone surrogates/canonical JSON.
- Runtime de conexões MCP vivas, processos, handshake, trust, sync e tool bridging.
- Diagnóstico de JSON inválido/truncado no contrato; hoje entradas inválidas podem virar lista vazia sem erro visível.
- Migração coordenada de `mcp:sync`, trusts e errors com UI/backend para não descartar falhas silenciosamente.

### 6.4 Automations

Já migrado: CRUD seguro, history/list/get/set-enabled/next-occurrence; active lease/admission ledger, fixtures compartilhadas, capability shadow, boundary harness, execution conductor shadow, stop-plan/cancel shadow, reverse runtime contract, conductor orchestrator, publication bridge e scheduler tick owner em Rust, todos ainda sem caller production para as fatias de runtime.

Pendente:

- Fechar o design de handoff/recovery para `claimed` sem ownership, startup/tick ownership e prevenção de split-brain em reverse-RPC failure antes da ativação.
- Promover o execution conductor compilado de shadow para um caller production apenas depois de reteste E2E.
- Scheduler e timers vivos.
- `run-now`/`stop` e admission/cancellation de execuções ativas.
- Integração com `AgentRuntime`, janelas, prompts, notificações e runtime state.
- Decidir separadamente se a corrida cancel-during-create caracterizada deve ser corrigida; isso é mudança de comportamento, não migração pura.

### 6.5 Terminal, processos, browser e permissions live

Rollout default do terminal owner:

| Plataforma | Default sem `MODUS_TERMINAL_OWNER` | Estado |
| --- | --- | --- |
| Windows x64 | Rust owner | Primeiro rollout production; `legacy` é opt-out explícito. |
| macOS x64/arm64 | TypeScript legacy | Aguardando smoke packaged antes de ampliar. |
| Linux x64 | TypeScript legacy | Limitado por PTY host glibc/non-musl e ausência de smoke packaged. |
| arm64 fora de macOS / demais plataformas | TypeScript legacy | Fora de escopo do rollout atual. |

`MODUS_TERMINAL_OWNER=rust` continua override explícito em qualquer plataforma. Valores inválidos caem no default da plataforma e emitem diagnóstico bounded/metadata-only; o valor bruto nunca entra em logs.

Já migrado ou em fundação mergeada: facade IPC Rust, grid/runtime/registry/shadow, event filtering server-side, adapter `pty-host`, reverse-RPC foundation, serviço vivo/concorrente com operações principais, adaptador Tauri, costura reverse-tools, ativação opt-in validada por E2E, lazy startup/passive navigation, correção da sincronização inicial de lifecycle, recovery após falha inicial reverse e observabilidade bounded de rotas/lifecycle/persistência/reconnect/PTY host. E2E de rotas/lifecycle passou em `6f60ec19`; a matriz Windows-first RT-ENV-01..04 passou em `50655101`, incluindo default sem env, override `rust`, opt-out `legacy` e override inválido com fallback bounded.

Pendente antes de ampliar o default além de Windows x64:

- Completar stress/restart e regressão packaged confidence do rollout Windows-first usando os sinais bounded já mergeados; persistência básica, Unicode spot-check, rotas rust-only/legacy-only, host único/no split-brain e cleanup já passaram na matriz RT-ENV.
- Smoke packaged em macOS x64/arm64 antes de ampliar o default além de Windows x64.
- Linux x64 permanece limitado por PTY host glibc/non-musl e ausência de smoke packaged; arm64 permanece fora de escopo.
- Manter a invariante de que navegação/listagem passiva nunca cria shells default; qualquer ampliação de plataforma além de Windows x64 exige novo gate/sequenciamento.
- Process registry/managed apps, cancellation e ownership de commands fora do path já coberto pelo terminal service.
- Browser tabs/remote views, writers/upserts vivos de recents, CDP/session lifecycle e permission coupling.
- Live permission/question decision brokers, writers SQLite de workspace grants e enforcement.
- Review execution e core agent runtime channels.
- Window close totalmente desacoplado de pending permission/question denial se ainda houver restos de compatibilidade.

### 6.6 Git/files/checkpoints restantes

Pendente ou parcial:

- Watchers de arquivos/git e invalidação coordenada.
- Partes restantes de checkpoint creation/cleanup ligadas ao runtime.
- Decisão sobre restore concorrente com run ativo sem alterar comportamento.
- Auditoria final de escritas cross-process em todos os stores SQLite/config files.

### 6.7 UI/Dioxus — próximos passos

Pendente:

- Transformar contratos/SSR counterparts em contribuições Dioxus realmente montadas no host.
- Continuar fatiando `lib.rs` e módulos restantes em plugins Rust puros.
- Integrar Activity Timeline completa, agent status cards, diff panel e settings simples como plugins Dioxus reais.
- Migrar composer completo, settings completo, groups/agents, files/terminal/browser/preview/plan e notifications UI.
- Resolver host-bound areas antes da remoção React: timers, portals, focus, measurement/ResizeObserver, clipboard, IPC, mutations, routing e motion runtime.
- Conformance visual por screenshots, a11y, localization, reduced motion, keyboard navigation e performance.
- Remover gradualmente rotas TypeScript/React depois que cada plugin Dioxus passar nos mesmos contratos.

### 6.8 Remoção da camada de compatibilidade

Só depois das fases anteriores:

1. Eliminar handlers duplicados do sidecar por domínio já migrado.
2. Reduzir `ws-transport` a fallback até nenhum canal production-critical depender dele.
3. Remover pi/Node runtime quando o host Rust tiver todas as promises/queues/hooks/streams.
4. Remover React renderer quando todas as UI regions estiverem em Dioxus e passarem na conformidade.
5. Remover shims Electron e dependências Node de produção.
6. Manter apenas ferramentas TypeScript de desenvolvimento/testes se ainda forem úteis.

### 6.9 Packaging, QA e release

Pendente:

- QA final em macOS/Windows/Linux das rotas migradas, incluindo smoke nativo após cada lote maior.
- Validar microfone/dictation real em hardware ou VM com audio input; a VM macOS atual não tinha dispositivo de entrada.
- Completar QA E2E de insights/blacklist/project memory quando sessões QA voltarem de quota.
- Manter o processo de release por marco agora que 0.1.22 e 0.1.23 estão publicadas; validar artefatos e runtime equivalente antes de cada próxima release. A versão `0.5` permanece reservada para a migração completa.
- Resolver diagnóstico MCP inválido e decisões de erro visíveis.
- Medir e otimizar startup, memória, IPC e uso de disco depois da remoção do sidecar.

### 6.10 Correções da revisão geral fora das frentes do usuário

O usuário está atacando diretamente Context Engine, memória persistente, Project Model, segurança de execução, subagentes e compactação. A fila deste roadmap evita duplicar essas frentes e cobre o restante da revisão geral em ondas pequenas/mergeáveis:

| Onda | Escopo | Estado |
| --- | --- | --- |
| 0 — risco/qualidade imediatos | RERANK cold path; PlanBuild/QA ordering; delivery acceptance; runtime/harness residual restante; cobertura compile CI Rust | RERANK/compile CI/all-targets/delivery/PlanBuild-QA/TaskState/orphan/FailureBlacklist/IntentGate/TaskClassifier/HarnessObserver/executionHistory mergeados; auditorias confirmaram que PlanBuild/QA e runtime/harness residual não têm recorte pequeno justificado agora; restam provas cross-platform/link/packaging |
| 1 — fundação mensurável | SQLite/AgentEventStore além dos primeiros índices; spill/repeat/observability; parser/invalidação QA | Primeiros índices, repeat guard, parser Cargo/pnpm/zero-test, shell read-only, spill inicial+cross-session, observability insufficient-data+poda write-only+lifecycle-only prune, generated run/tool indexes, tool-start lookup consolidation, stream expansion `tool_call_id`/`message_id`, unterminated-run lifecycle, lifecycle run matching, `getRunToolEvidence` e residual `message_id` em `runRowsFrom`/backfill mergeados; anti-joins/multi-session permission/question foram auditados e descartados por falta de ganho real; auditoria residual SQLite não recomenda outro recorte agora; resto parser permanece pendente; async/hash de QA foi auditado e descartado porque cache/stat validation enfraqueceria anti-stale/TOCTOU e redesign async teria custo desproporcional |
| 2 — generalização | QA verifier-first agnóstico por linguagem/OS e desacoplado deste monorepo | Expansões Rust, pnpm/zero-test, `mypy` explícito, output metadata privacy-safe vitest/jest/mocha, metadata obrigatória fail-closed e forma canônica `yarn exec --` mergeadas; auditoria `terminal_run` vs `bash` recomendou não ampliar certificação agora; npm/npx/bunx permanecem bloqueados por cache/proveniência; `ruff` permanece não certificado por mutação via config; pytest permanece bloqueado até fixture/infra Python pinada; Go ainda exige evidência JSON privacy-safe e prova de módulo/escopo; Windows/agnóstico pendente |
| 3 — arquitetura | Poda de tombstones/TS plugins/groups; decomposição de `PiSdkRuntime` via adapter; decisão de ownership vertical Rust vs novos shadows | Pendente |

Itens operacionais imediatos fora das frentes do usuário:

- Auditoria de PlanBuild/QA confirmou que built exige QA aceito e que `emitHarnessQA` está awaited; não há implementação residual justificada sem repro concreta de cancellation durante QA.
- `HarnessKernel.executionHistory` já foi podado como write-only/dead production; auditoria runtime/harness residual posterior não encontrou recorte pequeno justificado fora das frentes reservadas do usuário.
- Auditoria residual SQLite/AgentEventStore concluiu que, após generated indexes e residual `message_id`, não há outro recorte pequeno recomendado agora; permission/question anti-joins, multi-session e hashing QA foram descartados por falta de ganho ou segurança suficiente. Polling React/IPC existe, mas é frente separada de UI/runtime, não SQLite.
- QA parser flags/wrappers restantes e generalização agnóstica; output metadata privacy-safe/obrigatória e `yarn exec --` já existem, enquanto `terminal_run` vs `bash` foi auditado sem ampliação recomendada. npm/npx/bunx permanecem bloqueados por cache/proveniência, pytest por fixture/infra Python pinada, Go por evidência JSON/modulo/escopo, `ruff` por config mutante e Windows/agnóstico por probes/desenho.
- Compile all-targets e execução dos 281 testes do crate Tauri `app` já estão em CI; restam execução broader de crates menores se houver valor, cobertura cfgs Windows/macOS e prova link/packaging além do gate Linux atual.

## 7. Sequência operacional recomendada

Próximas entregas em ordem:

1. Iniciar a onda arquitetural fora das frentes do usuário: auditar poda de tombstones/TS plugins/groups e ownership vertical Rust vs shadows, começando pelo overlap production-active de schema SQLite TS/Rust se houver recorte seguro.
2. Expandir evidência de output QA tipada/privacy-safe somente onde houver forma canônica segura; manter npm/npx/bunx fail-closed e avançar Windows/Ruff somente após provas específicas, sem ativar pytest/Go antes dos gates documentados e sem reabrir a ampliação terminal/bash já descartada.
3. Completar CI Rust além do compile all-targets e testes do crate `app` já mergeados: avaliar execução broader de crates menores, cfgs Windows/macOS e prova link/packaging sem reintroduzir `modus-icu-collator` no production graph.
4. Executar o gate E2E restante do reverse terminal owner (persistência/shutdown/reconnect, decisão macOS/Linux, stress/restart/packaged confidence) antes de qualquer proposta default-on adicional.
5. Evoluir automations handoff/recovery além dos envelopes strict pure/unrouted somente depois do gate terminal imediato.
6. Continuar fundações puras restantes do agent runtime, priorizando qualquer decisão ainda embutida em `pi-sdk-runtime.ts`, e criar design/implementação do pi agent worker protocol sem mudar comportamento externo.
8. Em paralelo, transformar os primeiros componentes Dioxus já validados em contribuições montadas reais, começando por leaf/shell/activity surfaces de baixo acoplamento.
9. Construir o `model-registry` Rust plugin como pré-requisito para provider/model IPC e preparar activation MCP/trust somente depois dos gates de collation/canonical JSON/runtime pin.
10. Planejar o follow-up release/migration de rename completo (`productName`, identifiers, install/userData paths e asset names) separadamente da fatia visual já mergeada.
11. Executar a poda arquitetural de tombstones/TS plugins/groups e decisão de ownership vertical Rust antes da remoção progressiva de canais sidecar.

## 8. Marcos com critérios de aceite

| Marco | Critério de aceite |
| --- | --- |
| M1 — Backend services majoritariamente Rust | Todos os canais sem estado vivo migrados; nenhum writer duplicado inseguro; CI real verde. |
| M2 — UI contracts majoritariamente Rust | Pure UI logic/catálogos/principais projeções validados por fixtures TS/Rust. |
| M3 — Primeiro plugin Dioxus montado | Uma superfície real renderizada por Dioxus em produção atrás de feature flag, com screenshot/a11y parity. |
| M4 — Pi worker protocol | pi roda isolado atrás de protocolo estável; eventos/hooks preservam ordem e cancellation. |
| M5 — Agent runtime host Rust | prompt/abort/compact/queue/permission/question passam pelo host Rust sem proxy completo para Node. |
| M6 — Model/MCP/automation/terminal vivos migrados | Registries/processos/timers/conexões pertencem a plugins Rust com testes de concorrência. |
| M7 — React renderer removido | Todas as regions são contribuições Dioxus; renderer React não participa do caminho production. |
| M8 — Node sidecar removido | Nenhum serviço production-critical depende do sidecar; shims Electron removidos. |
| M9 — Release candidate Rust-native | Packaging/QA multiplataforma, updater assinado, smoke E2E e performance validados. |

## 9. Riscos e bloqueios conhecidos

| Risco/bloqueio | Impacto | Mitigação |
| --- | --- | --- |
| pi SDK e promises vivem em Node | Impede mover `agent:prompt` e runtime sem split brain | Worker protocol + host Rust de orquestração antes da substituição final. |
| Model registry compartilhado por vários consumidores | Migrar um canal isolado muda comportamento ou duplica estado | Migrar/bridge registry inteiro antes dos dependentes. |
| Writers concorrentes de `auth.json`/`models.json`/`mcp.json` | Lost update cross-process | Mover todos os writers juntos ou usar locking/transação compatível. |
| Automation runtime acoplado a AgentRuntime | `run-now/stop` não podem ser migrados isoladamente | Bridge/shadow primeiro; runtime depois do agent host. |
| UI host-bound areas | SSR parity não basta para montar Dioxus real | Implementar host services Rust para timers/focus/portals/measurement/motion/IPC. |
| Diagnóstico MCP inválido ausente | Usuário pode não ver erro de config | Decisão de contrato UI+backend e migração coordenada. |
| Sessões QA/child suspensas por quota | Menos paralelismo e QA nativo atrasado | Continuar incremental nas sessões principais; retomar QA quando quota voltar. |
| Vercel rate-limit/Kody externos | Ruído no merge readiness | Excluídos explicitamente; todos os checks reais continuam obrigatórios. |
| `window.confirm` em WKWebView retorna false | Bloqueia delete via UI em macOS/Tauri | Tratar na frente renderer/UI, preservando comportamento desejado. |
| Sem microfone no VM de QA | Dictation real não verificado ponta a ponta | QA em hardware/VM com audio input antes do release. |

## 10. Regras de execução para as próximas PRs

- Uma fatia vertical por PR sempre que possível; batches somente quando reduzem rebase/CI sem misturar comportamento.
- Toda extração pura deve ter fixture compartilhada TypeScript/Rust quando houver comportamento não trivial.
- Não mover escritores parciais de arquivos/DB compartilhados se outro writer TypeScript ficar para trás.
- Não reordenar probes lazy nem alterar ordem de eventos; fixtures devem pinar invocation order quando relevante.
- Não trocar `undefined` por `null` no wire sem conversão explícita do contrato.
- Não agrupar alteração visual/redesign com migração.
- Não mergear com falha real em CI; retrigger apenas para flake/infra comprovada e sem ignorar evidência.
- Atualizar este ROADMAP quando um marco inteiro mudar de estado, não a cada micro-PR.
