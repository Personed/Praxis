# Praxis Harness 2.0 — Production Consolidation

Data da fotografia inicial: 2026-12-03. Base operacional original: `fca9810a` após os merges de #855, #856 e #857. A tabela de status e os buckets agregados são vivos e foram reconciliados em 2026-12-07 contra `6050d872` (S4/S8 Validado); a seção `Resumo da contagem (2026-12-06)` permanece como histórico datado. Este documento é a fila executiva principal do harness; a migração Rust passa a ser avaliada por propostas independentes.

A matriz independente de critérios, reproduções e evidências vive em [`general-review-validation-coverage-matrix.md`](./general-review-validation-coverage-matrix.md). Ela é a fonte fina de subcritérios SEC/FUN/QA/HAR/PERF/ARCH/CI/EVAL. A contagem mestre abaixo é de 40 unidades; não há pontuação duplicada entre as duas matrizes.

## Diretriz vigente

1. Prioridade absoluta: qualidade funcional, segurança e capacidade comprovada do harness de transformar inteligência do modelo em entregas corretas.
2. Otimizações secundárias de SQLite/EventStore, migrações shadow e remoções não relacionadas ficam suspensas, salvo quando indispensáveis a uma remediação.
3. Nenhuma funcionalidade é concluída apenas porque compila ou tem teste unitário. Cada unidade exige evidência antes/depois vinculada a SHA e, quando aplicável, validação adversarial/E2E/inferência real.
4. Não alterar automaticamente modelo, provedor ou nível de raciocínio escolhido pelo usuário.
5. Novas flags, crates, abstrações ou ativação produtiva exigem necessidade comprovada e avaliação controlada.
6. Pull requests só entram com CI real verde no SHA exato; Kody e rate-limit externo da Vercel permanecem exceções já aprovadas.

## Contabilização mestre das 40 unidades

Baseline em 2026-12-03, pós-#855/#856/#857:

| Estado | Unidades | Total |
|---|---|---|
| Validado | R4, R5, R6, Q4, S4, S8 | 6/40 |
| Parcial | S1, S3, R1, R3, R7, C1-C5, Q2, Q5, X1-X4, A1, A3, P1, M2, E1 | 21/40 |
| Não iniciado | S2, S5-S7, R2, C6, C7, Q1, Q3, A2, M1 | 11/40 |
| Bloqueado | P2, E2 | 2/40 |
| Implementado sem evidência / Regressão | — | 0/40 |

Estados permitidos: **Validado**, **Parcial**, **Implementado sem evidência**, **Não iniciado**, **Bloqueado**, **Regressão**. Uma unidade só é validada quando todos os seus subcritérios passam.

## Ordem obrigatória de execução

### P0 — Segurança e isolamento

| Unidade | Estado em `fca9810a` | Próximo marco |
|---|---|---|
| S1 classificação segura de shell | Parcial | #856 mergeado com lexer/allowlist fail-closed TS+Rust; falta consumo produtivo confirmado e probes de enforcement |
| S2 isolamento real de execução/filesystem | Parcial | Linux x86_64 já tem enforcement real evidenciado em workers de plugin: namespaces, cgroup memory/cpu/pids por worker, RLIMIT_NOFILE/EMFILE, lifecycle/teardown concorrente e SEC-12 com errno Landlock/SIGSYS serializado (#1138 em `366fcc76`, artefato real no head de código idêntico `8e96fc1b`). SEC-12 exact-main foi verificado em `388102e9` pelo run `47745083695`, artefato `16027402217` (`classification=proof_passed`, cinco probes enforced/observed, filesystem `EACCES`+`exit 0`, socket/exec/mount `SIGSYS` 31, controles vacuous/escape rejeitados). A retenção exact-SHA da lane real existe como `s2-linux-enforcement-evidence` com gate fail-closed. **Não concluído**: execução produtiva de plugins externos continua fail-closed/ausente antes de artifact transfer; `execute_plugin_catalog` é plumbing/probe, não ingresso desktop; Windows/macOS permanecem fail-closed e fora do escopo probado |
| S3 CDP, URLs e abas autenticadas | Parcial | #1146 integrada em main `0d59d972` (2026-12-07): fatia G/SEC-03 com handler Rust produtivo compartilhado e controlled-browser real em Chromium pinado `158.0.8127.107`; reexecução exact-main verde no run `47726138471`, job `146324748896` — métodos críticos e URLs `file:`/`javascript:` negados antes do dispatch, loopback local legítimo permitido, projeções redatadas. Por D4, localhost/rede privada em navegação é permitido, não há allowlist fixa de hostnames web e `web_fetch` é política separada. Screenshots/snapshots/eventos e leitura de página, inclusive de abas autenticadas, são classificados como leitura normal non-dangerous conforme ADR D3 e cobertura de `browser-tools`/`registry`; leitura credencial permanece separada. Permanecem abertos aprovação de `browser.control` perigoso em `auto`, demais vetores SEC-03/SEC-04, decisão/evidência sobre canonicalização ou reescrita da URL CDP antes do dispatch e o fechamento dinâmico da reprodução V0 |
| S4 autorização/posse de terminais | Validado | #1147/#1151/#1152/#1155 integradas: validação sessão/workspace em leitura (events+list), escrita e encerramento com enforcement nos dois boundaries antes do serviço; CREATE vinculado à seleção main-owned com overwrite de `windowLabel` e negação pré-spawn; isolamento cruzado testado nos dois backends; contrato do terminal do usuário preservado no workspace. Residuais não bloqueantes: internal callers Rust dependem da cadeia upstream reverse-RPC; fallthrough de unknown-id deliberado |
| S5 keychain nativo e CSP | Parcial | #1141 integrada em main `ae4a31ee` (2026-12-06): evidência packaged exact-SHA nas 3 plataformas (run 47715626592) — migração byte-exata, keychain-only, disagreement fail-closed, CSP explícita válida; residuais documentados na matriz: keychain-unavailable nativo só em Linux, backend volátil só em unitário, wildcard `localhost` indeterminado, `unsafe-eval` retido sem prova dinâmica |
| S6 SSRF e limites de streaming | Não iniciado | recorte em implementação; bloquear destinos proibidos e limitar stream antes de materializar corpo |
| S7 REA opt-in e trust MCP | Não iniciado | REA opt-in/perigoso; invalidar trust quando schemas/descrições mudarem |
| S8 subagente desconhecido fail-safe | Validado | #857 mergeado; reexecução diferencial verificada independentemente no exact-main run 47702902978, job 146250780036 (log bruto); fixture 11 casos TS/Rust com 7 negativos adversariais (typos/case/whitespace/unicode); rejeição de explícito desconhecido antes de rota/dispatch/persistência, fallback só por omissão; validação independente concluída na auditoria #898 em `6050d872` |

### P1 — Confiabilidade do runtime

| Unidade | Estado inicial | Próximo marco |
|---|---|---|
| R1 FailureBlacklist | Parcial | validar escopo/invalidação cross-revision e UI de inspeção/limpeza |
| R2 IntentGate PT-BR+EN | Não iniciado | matriz multilíngue destrutiva/negativa/discussiva |
| R3 TaskClassifier/auto-spawn | Parcial | exigir opt-in/limiar auditável para especialistas automáticos |
| R4 runs órfãos | Validado | preservar regressão em cada mudança de lifecycle |
| R5 PlanBuild/QA | Validado | preservar ordenação/await/aceite em mudanças de runtime |
| R6 evidência read-only | Validado | correção adversarial de #855 mergeada em `f0c639d3`; preservar regressões de invalidação read-only |
| R7 RERANK-03 | Parcial | matriz cold/warm completa, persistência de cache e deadline |

### P2 — Inteligência contextual e memória

C1-C7 permanecem prioritárias após P0/P1: estimação de tokens/budget, retrieval FTS/ranking, staleness/promoção de memória, injeção duplicada, coerência ProjectModel, integração CodeGraph e `include_code`/single-flight. Nenhuma está validada; evidências independentes devem confirmar a implementação da frente responsável.

### P3 — Verifier-first universal

| Unidade | Estado inicial | Próximo marco |
|---|---|---|
| Q1 descoberta de workspaces/ecossistemas | Não iniciado | fixtures TS/Rust/Python/Go fora do monorepo |
| Q2 suporte Rust/Go/Python/JS/TS | Parcial | pytest/Go permanecem bloqueados até fixtures/evidência adequados; não alargar wrappers inseguros |
| Q3 Windows/plataformas | Não iniciado | probes e certificação Windows/macOS/Linux |
| Q4 args/escopo/read-only/zero-test | Validado | preservar regressões #828/#830/#832/#852/#854 |
| Q5 bash/terminal/evidência/revisão | Parcial | resolver lacuna `terminal_run`/filtro e completar propagação vinculada à revisão testada |

### P4 — Gestão de contexto

X1-X4: compactação integrada ao Pi SDK, pruning estrutural preservando KV, spill sem recursão com quotas/tombstones e repeat guards reais/ciclos. Todas parciais; ativação produtiva somente depois de avaliação controlada com sessões longas.

### P5 — Subagentes

A1-A3: reserva atômica/cancelamento/worktree isolation, cleanup/proibição de commit após falha e resultados completos com espera orientada a eventos. Nenhuma validada; não alterar modelo configurado pelo usuário.

### P6 — Performance e arquitetura

| Unidade | Estado inicial | Próximo marco |
|---|---|---|
| P1 EventStore consultas/índices | Parcial | somente retomar se indispensável; polling/consultas críticas ainda têm residuals medidos |
| P2 hashing assíncrono seguro | Bloqueado | exige redesign async sem enfraquecer anti-stale/TOCTOU |
| M1 decomposição PiSdkRuntime | Não iniciado | decompor por domínios com contratos e adapter Pi SDK |
| M2 pipeline único/ownership Rust produtivo | Parcial | novas fatias shadow suspensas; medir tráfego/responsabilidades produtivas migradas |

### P7 — CI e avaliação de inteligência aplicada

| Unidade | Estado inicial | Próximo marco |
|---|---|---|
| E1 CI de crates/plataformas/packaging | Parcial | ampliar testes executados, cfgs Windows/macOS, link e smoke packaged |
| E2 PraxisBench/baseline real | Bloqueado | corpus/metodologia credentials-agnostic em desenho; execução bloqueada até credencial/provedor de inferência real |

## PraxisBench

O benchmark deve comparar Pi SDK sem harness, Praxis baseline, Praxis candidato e Codex em ambiente comparável, usando o mesmo modelo/esforço sempre que possível. Métricas mínimas: conclusão correta, qualidade, regressões, tokens, custo, latência, intervenções humanas, recuperação autônoma, chamadas redundantes, precisão de memória, RAM/CPU e falsos positivos/negativos do Verifier-First.

A execução com inferência real está bloqueada até existir credencial/provedor configurado. Nenhuma superioridade sobre Codex pode ser declarada sem comparação controlada.

## Sequência operacional imediata

1. Validar S6/#web_fetch em recortes pequenos com testes negativos/adversariais.
2. Reexecutar os fixtures diferenciais que faltam para elevar S1 de Parcial para Validado somente com evidência em main.
3. Atacar S3/S5/S7 sem misturar com S2/sandbox ou redesign de IPC.
4. Preservar R4/R5/R6/Q4 com regressões diferenciais.
5. Manter PraxisBench credentials-agnostic avançando em paralelo, sem fabricar evidência.
6. Atualizar a contagem das 40 unidades somente quando houver evidência vinculada a SHA; registrar bloqueios externos sem declarar conclusão.
