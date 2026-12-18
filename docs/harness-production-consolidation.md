# Praxis Harness 2.0 — Production Consolidation

Data da fotografia inicial: 2026-12-03. Base operacional original: `fca9810a` após os merges de #855, #856 e #857. A tabela de status e os buckets agregados são vivos e foram reconciliados em 2026-12-07 contra o exact-main verde `5313d715` e as integrações até `4c52041e` (S7 Validado; implementações ainda não validadas explicitamente separadas); a fila operacional foi reconciliada novamente em 2026-12-08 no fechamento de M0 contra `f55aea4f`; a seção `Resumo da contagem (2026-12-06)` permanece como histórico datado. Este documento é a fila executiva principal do harness; a migração Rust passa a ser avaliada por propostas independentes. Em 2026-12-08, o estado intermediário de M1 foi reconciliado contra a linha integrada até `c4d32849`, o baseline M2 foi reconciliado contra `3e421263`, com R2 Validado por #1218, e o fechamento de evidência M2 foi reconciliado contra `78866db5`, com R1/R3/R7 Validados.

A matriz independente de critérios, reproduções e evidências vive em [`general-review-validation-coverage-matrix.md`](./general-review-validation-coverage-matrix.md). Ela é a fonte fina de subcritérios SEC/FUN/QA/HAR/PERF/ARCH/CI/EVAL. A contagem mestre abaixo é de 40 unidades; não há pontuação duplicada entre as duas matrizes.

## Diretriz vigente

1. Prioridade absoluta: qualidade funcional, segurança e capacidade comprovada do harness de transformar inteligência do modelo em entregas corretas.
2. Otimizações secundárias de SQLite/EventStore, migrações shadow e remoções não relacionadas ficam suspensas, salvo quando indispensáveis a uma remediação.
3. Nenhuma funcionalidade é concluída apenas porque compila ou tem teste unitário. Cada unidade exige evidência antes/depois vinculada a SHA e, quando aplicável, validação adversarial/E2E/inferência real.
4. Não alterar automaticamente modelo, provedor ou nível de raciocínio escolhido pelo usuário.
5. Novas flags, crates, abstrações ou ativação produtiva exigem necessidade comprovada e avaliação controlada.
6. Pull requests só entram com CI real verde no SHA exato; Kody e rate-limit externo da Vercel permanecem exceções já aprovadas.

## Registro M0 — fila congelada e merges da trilha (#1185)

Snapshot de fechamento operacional em 2026-12-08: a fila terminou com **zero PRs abertas** depois do merge fast-forward de #1178 em `f55aea4fb9a08cac1d6e440138ef6f37653a4039`. #1209 foi fechada sem merge por ser pure/unrouted/parity-only sob a regra vigente da #1184; #1208 foi fechada sem merge por pertencer ao Marco 2, com branch preservada. O SHA exact-head de #1208 (`9e08e6ad`) tinha 19/20 checks verdes e uma falha em `typecheck · test · biome`; esse resultado não deve ser citado como 20/20.

| PR | Integração em main | Evidência vinculada |
|---|---|---|
| #1177 — REV-005, referências de anexos da revisão | head `fdfa4bb4`; merge `2844c1e5` | CI exact-head 20/20 no run `47856045940`. O exact-main do merge (`2844c1e5`) falhou por ETXTBSY no run `47916649694`; a robustez foi corrigida por #1195 e o estado integrado final foi revalidado em `f55aea4f` |
| #1180 — REV-009/REV-012, causas de importação incompleta | head `f64ede8f`; merge `b0ac9ed4` | O run exact-head `47855922185` terminou 19/20 com `plugin-containment · macos-latest` cancelado, portanto **não** é evidência standalone verde. O merge já estava em main antes do congelamento e faz parte do estado integrado validado em `f55aea4f` |
| #1181 — REV-013, precondições de patch da revisão | head `b0fa132d`; merge `a3c635ab` | O run exact-head `47855187513` terminou 19/20 com `plugin-containment · macos-latest` cancelado, portanto **não** é evidência standalone verde. O merge já estava em main antes do congelamento e faz parte do estado integrado validado em `f55aea4f` |
| #1182 — REV-012, recuperação de reviews Pi interrompidas | head `6f5722b3`; merge `dee10699` | O run exact-head `47856876304` terminou 19/20 com `plugin-containment · macos-latest` cancelado, portanto **não** é evidência standalone verde. O merge já estava em main antes do congelamento e faz parte do estado integrado validado em `f55aea4f` |
| #1178 — REV-003, confirmação da conversa ativa antes de medir browser | head/merge `f55aea4f` | CI exact-head 20/20 no run `47967375583` e exact-main 20/20 no run `47968310208`; merge fast-forward em 2026-12-08. Como esse SHA inclui a main anterior completa, ele também é a evidência verde do estado integrado final da fila |

Merges recentes relevantes já incorporados antes de `f55aea4f`:

| PR | Integração em main | Evidência vinculada/nota |
|---|---|---|
| #1193 — restauração do heading de licença exigido por third-party notices | head `23e49f6b`; merge `9ef91d0e` | CI exact-head 20/20 no run `47875494373`; corrigiu a falha herdada de `third-party-notices` |
| #1195 — retry bounded de ETXTBSY nos dois spawn layers | head/merge `5313d715` | CI exact-SHA 20/20 no run `47941149041`; corrigiu o flake de infraestrutura que tinha derrubado exact-main |
| #1196 — port Rust strict pure/unrouted de pruning de compactação | head `f8615696`; merge `4c52041e` | CI exact-head 20/20 no run `47941094197`; merge anterior à correção da esteira, mas esta classe de PR pure/unrouted/parity-only agora é proibida pela #1184 |
| #1199 — reconciliação documental da matriz após S7 | head `65e7c2fc`; merge `38679de7` | CI exact-head 20/20 no run `47949632965`; registrou a contagem viva 9/40 e separou `Implementado sem evidência` |
| #1207 — port Rust strict pure/unrouted de preservation rendering | head `2f66e25e`; merge `bcf2f730` | CI exact-head 20/20 no run `47964674280`; merge anterior à correção da esteira, mas esta classe de PR pure/unrouted/parity-only agora é proibida pela #1184 |

Regra de leitura: a tabela não reclassifica retroativamente como verdes os runs cancelados de #1180/#1181/#1182. Ela registra o estado real da fila e usa `f55aea4f`/runs `47967375583` e `47968310208` apenas como evidência do estado integrado final que já continha esses merges.

## Registro M3 — evidências verifier-first e REV (#1188)

Snapshot documental em 2026-12-08 contra o exact-main integrado `e4333b2196c9c1bb60301fcab7bccb3bba0b304b`, CI 20/20 verde no run `48154584144`. Este registro não fecha M3: REV-006 Slice 1 e a lane Tier M model-in-loop continuam pendentes.

| Critério #1188 | Estado documental | Evidência e limite |
|---|---|---|
| Q5 — lacuna `terminal_run` + teste negativo | Atendido | #1227 entrou em `ef074f33` com exact-head 20/20 no run `48135369571`; `terminal_run` é core no filtro TS/Rust, o teste cold/warm prova que ranker vazio não esconde `terminal_run`, e uma ferramenta não-core de controle permanece omitida. `bash` não foi ampliado |
| Q2 — Rust/Go/Python/JS/TS no Linux | Atendido no escopo Linux x86_64 | #1229 (`pytest-test-summary-v1`) teve exact-head 20/20 no run `48148088221`; #1230 (`go-test-json-v1` + contrato Linux) teve exact-head 20/20 no run `48152200243` e exact-main 20/20 no run `48154584144`. Wrappers de download/inseguros permanecem fail-closed |
| REV-017 — fixtures positivas/negativas | Tier D atendido; Tier M pendente | #1226 trouxe fixtures herméticas de defeito introduzido/válido/preexistente, oracle pré-execução, matcher semântico e harness com reviewers falsos positivo/negativo. O exact-head `48131410757` teve uma lane macOS cancelada; o crédito final usa o exact-main integrado `e4333b21` 20/20. Não é evidência de qualidade do revisor model-in-loop |
| Suíte REV — fluxo dirty/untracked, defeito/sem defeito, captura/exportação, publicação, reabertura e limpeza | Cobertura Tier D substancial; critério ainda não fechado | #1228 encadeia componentes produtivos sobre SQLite/git reais: snapshot dirty/untracked, captura/exportação, publicação na sessão original, deduplicação, reopen e cleanup, além de crash na publicação e órfão. A reprodução comportamental de defeito/sem defeito existe nas fixtures REV-017 de #1226, mas ainda não está integrada a uma lane model-in-loop do fluxo produtivo. O exact-head `48139551903` teve uma lane macOS cancelada; o crédito de plumbing usa o exact-main integrado `e4333b21` 20/20. O revisor usa saída sintética no seam; não prova verdict quality nem fecha a suíte REV completa |
| REV-002/REV-003 — relatórios Linux x86_64 com SHA/run | Bookkeeping da #1188 atendido; homologação produto-wide não concedida | REV-002: relatório commitado `2026-12-05-kiri-rev002-linux-x64-runtime-pass-gh47584601081.json`, run `47584601081` no SHA `964a1126`, job `linux-x64-deb` verde. REV-003: relatório commitado `2026-12-06-kiri-rev003-linux-x64-browser-media-pass-gh47587751860.json` mais pós-verificação independente, run `47587751860` no SHA `653104bf`, job `linux-x64-deb` verde. Os workflows completos ficaram vermelhos/cancelados por lanes Windows/macOS fora da v1; o crédito é apenas do artefato/job Linux x64 vinculado ao SHA. Os próprios relatórios declaram escopo estreito e não provam READY produtivo, multiplataforma, hidden-view ou consumidor final |

## Contabilização mestre das 40 unidades

A candidata de 18/12/2026 mantém os 18 aceites anteriores, com as evidências originais de `de1f3bbf`, `3e421263` e `78866db5`. A [matriz detalhada](general-review-validation-coverage-matrix.md) registra o início de A2, Q1 e M1 e o estado parcial de E2. A homologação de um novo pacote continua pendente.

| Estado | Unidades | Total |
|---|---|---|
| Validado | S1, S2, S3, S4, S5, S6, S7, S8, R1, R2, R3, R4, R5, R6, R7, Q2, Q4, Q5 | 18/40 |
| Parcial | C1, Q1, X2, X3, X4, A1, A2, A3, P1, M1, M2, E1, E2 | 13/40 |
| Não iniciado | Q3 | 1/40 |
| Bloqueado | P2 | 1/40 |
| Implementado sem evidência | C2, C3, C4, C5, C6, C7, X1 | 7/40 |
| Regressão | — | 0/40 |

Estados permitidos: **Validado**, **Parcial**, **Implementado sem evidência**, **Não iniciado**, **Bloqueado**, **Regressão**. Uma unidade só é validada quando todos os seus subcritérios passam.

## Ordem obrigatória de execução

### P0 — Segurança e isolamento

| Unidade | Estado reconciliado | Próximo marco |
|---|---|---|
| S1 classificação segura de shell | Validado | #856 + #1115 integradas: lexer/allowlist fail-closed, deletes como `file.delete` high, git writes como `git.write` high, paridade TS/Rust e consumo produtivo confirmado; reexecução diferencial das 11 evasões em `6d19b2aa` sem caso non-dangerous. #1212 integrada em `fd805517`: probe de comando perigoso negado antes da execução no caminho produtivo; exact-head 20/20 run `47970331972`, exact-main 20/20 run `47971383077` |
| S2 isolamento real de execução/filesystem | Validado | Linux x86_64 mantém enforcement real evidenciado em workers de plugin e SEC-12 exact-main verificado em `388102e9` pelo run `47745083695`, artefato `16027402217`; lane `s2-linux-enforcement-evidence` com gate fail-closed. #1215 integrada em `c4d32849` documentou formalmente o limite v1 em `docs/releasing.md`/`README.md`: execução produtiva de plugins externos/community fora da v1, admission default-deny/fail-closed; exact-head 20/20 run `47977657095`, exact-main 20/20 run `47978495302`. Ensaio manual verde em `de1f3bbf`: run `47987411838`, artifact `plugin-sandbox-probe-linux` `16134793467`, `classification=proof_passed`, enforcement positivo 5/5 e controles vacuous/escape rejeitados. Por decisão formal do usuário isso fecha M1; o gate oficial de release vira requisito M4/#1189: dispatch manual verde no SHA exato do release candidate v1 |
| S3 CDP, URLs e abas autenticadas | Validado | #1146/#1165 já tinham evidenciado controlled-browser real, negação de `file:`/`javascript:` e canonicalização CDP sem divergência. #1211 integrada em `8528054a`: `browser.control` high-risk exige aprovação em modo `auto` antes do dispatch, denial bloqueia `Runtime.evaluate`, workspace grants respeitados e read-only CDP não prompta; exact-head 20/20 run `47971351137`, exact-main 20/20 run `47972084116`. Validação independente pós-merge confirmou enforcement em main e espelho Rust 132/132. Checksum do download Chromium permanece follow-up operacional fora do critério M1 |
| S4 autorização/posse de terminais | Validado | #1147/#1151/#1152/#1155 integradas: validação sessão/workspace em leitura (events+list), escrita e encerramento com enforcement nos dois boundaries antes do serviço; CREATE vinculado à seleção main-owned com overwrite de `windowLabel` e negação pré-spawn; isolamento cruzado testado nos dois backends; contrato do terminal do usuário preservado no workspace. Residuais não bloqueantes: internal callers Rust dependem da cadeia upstream reverse-RPC; fallthrough de unknown-id deliberado |
| S5 keychain nativo e CSP | Validado | #1141 já evidenciou migração byte-exata/keychain-only/CSP explícita em pacote. #1213 integrada em `4dba182c` tornou keychain-unavailable visível/classificado (`keychain_unavailable`, probe real não-destrutivo, mensagem explícita, sem fallback plaintext); exact-head 20/20 run `47973496016`, exact-main 20/20 run `47974134513`. #1214 integrada em `301c0ecc` removeu `http://localhost:*`/`ws://localhost:*` da CSP produtiva, alinhou devUrl a `127.0.0.1:5173` e preparou harness runtime positiva; exact-head 20/20 run `47976387704`, exact-main 20/20 run `47977450089`. Prova dinâmica manual verde em `de1f3bbf`: run `47984525216`, artifact `packaged-security-probe-linux-diagnostics` `16134033586`, renderer boot/WebSocket/CSP sem wildcard sem violações e keychain negativo acionável sem plaintext; `unsafe-eval` segue measurement-only |
| S6 SSRF e limites de streaming | Validado | #1111 integrada em `13dc6311` com CI exact-SHA 19/19: backpressure estrito one-chunk, cancelamento do chamador, timeout-vs-abort, gzip/origem, redirects/SSRF e cap de streaming; reexecução diferencial em `6d19b2aa` com 61/61 testes e repro original não reproduzindo |
| S7 REA opt-in e trust MCP | Validado | #1149/#1170 integradas; SEC-09 provou invalidação de trust com servidor MCP real stdio/SDK oficial/SQLite file-backed, SEC-08 classificou `rea.call` como perigoso com aprovação e evidência de startup/lifecycle. Validação independente reproduzida em `2844c1e5` (75/75 SEC-08, SEC-09 real 2/2, paridade Rust zero falhas); exact-main verde `5313d715` 20/20 e main `4c52041e` verde 20/20 no run `47943045810`; transferência registrada como aceite por não-impacto do delta. #900 permanece aberta para fechamento coordenado |
| S8 subagente desconhecido fail-safe | Validado | #857 mergeado; reexecução diferencial verificada independentemente no exact-main run 47702902978, job 146250780036 (log bruto); fixture 11 casos TS/Rust com 7 negativos adversariais (typos/case/whitespace/unicode); rejeição de explícito desconhecido antes de rota/dispatch/persistência, fallback só por omissão; validação independente concluída na auditoria #898 em `6050d872` |

### P1 — Confiabilidade do runtime

| Unidade | Estado reconciliado | Próximo marco |
|---|---|---|
| R1 FailureBlacklist | Validado | #962 registra/expõe escopo de revisão. #1222 mergeada em `da1492de` com exact-head 20/20 run `48121833291`: painel Settings → Workspace inspeciona/limpa em EN/PT-BR, invalidação cross-revision natural provada em `pi-sdk-runtime.test.ts` e roundtrip IPC `list → clear → list` coberto em Rust por strategy/`clearAll`. Push intermediário teve lane macOS cancelada; crédito final no exact-main integrado `78866db5` 20/20 run `48127569431` |
| R2 IntentGate PT-BR+EN | Validado | #963 ampliou PT-BR/EN/misto, negação/pergunta/conjunções. #1218 mergeada em `8a6ccbd8` com head `20114f52` fecha evasões unicode/newline via NFKC+NFC, remoção de `Cf`, homóglifos cirílicos e newline como fronteira; matriz adversarial PT-BR/EN commitada cobre positivos, controles negativos e limites regex documentados. CI exact-head 20/20 run `47991399563`; exact-main do merge verde run `47992355716`; `3e421263` inclui o merge e fechou 20/20 no run `47993085086`; verificação focada complementar passou 232/232 em `intent-gate.test.ts` |
| R3 TaskClassifier/auto-spawn | Validado | #964 implementou opt-in default-off, limiar, auditoria, custo/latência e preservação de modelo. #1224 fast-forward `a2a22272` com exact-head 20/20 run `48125134067`: controle positivo/negativo não-vacuoso no caminho real `PiSdkRuntime`; com opt-in dispara especialista read-only e persiste payload auditável `autoSpawn`, sem opt-in não chama `runSubagent` nem persiste `harness.route`. Exact-main integrado `78866db5` 20/20 run `48127569431` |
| R4 runs órfãos | Validado | preservar regressão em cada mudança de lifecycle |
| R5 PlanBuild/QA | Validado | preservar ordenação/await/aceite em mudanças de runtime |
| R6 evidência read-only | Validado | correção adversarial de #855 mergeada em `f0c639d3`; preservar regressões de invalidação read-only |
| R7 RERANK-03 | Validado | #965 instrumentou cold/warm/cache persistente TS/Rust preservando deadline/not-ready/fallback. `local-models` cobre persistência bit-exact/restart, invalidação, cold/warm e deadline incluindo IPC; #1223 head `52f038867`/merge `78866db5` fecha wiring end-to-end `cacheState`/hits/misses até a linha de decisão `cache=warm hits=N misses=0`. Exact-head standalone teve ICU macOS cancelado; crédito final no exact-main integrado `78866db5` 20/20 run `48127569431` |

### P2 — Inteligência contextual e memória

C1-C7 permanecem prioritárias após P0/P1. Estado reconciliado: C1 segue Parcial porque a medição/fidelidade por modelo ainda não foi validada; C2-C7 estão implementadas em main (#973/#976/#977/#981/#987/#988) mas classificadas como `Implementado sem evidência` até avaliação independente de relevância/recall, staleness, injeção/orçamento, hit-rate/stale hits, `include_code`/single-flight e regras/skills. Nenhuma está validada.

### P3 — Verifier-first universal

| Unidade | Estado inicial | Próximo marco |
|---|---|---|
| Q1 descoberta de workspaces/ecossistemas | Parcial | Descoberta npm por nome único, diretório e manifesto. Faltam outros ecossistemas e repositórios de terceiros. |
| Q2 suporte Rust/Go/Python/JS/TS | Validado | contrato Linux x86_64 documentado na matriz de cobertura; preservar parsers Cargo/pytest/Go e não alargar wrappers inseguros |
| Q3 Windows/plataformas | Não iniciado | probes e certificação Windows/macOS/Linux |
| Q4 args/escopo/read-only/zero-test | Validado | preservar regressões #828/#830/#832/#852/#854 |
| Q5 bash/terminal/evidência/revisão | Validado | #1227 tornou `terminal_run` core no filtro TS/Rust sem ampliar `bash`; teste cold/warm prova a preservação de `terminal_run` com controle não-core omitido. Preservar exact-head `48135369571` e exact-main integrado `e4333b21`/`48154584144` |

### P4 — Gestão de contexto

X1-X4: X1 está implementada em main (#1153) com hook real `session_before_compact`, resumo nativo Pi e preservação estruturada, mas permanece `Implementado sem evidência` até revalidação independente final e cenário longo. X2-X4 permanecem Parciais; #1196 é paridade Rust strict pure/unrouted e não conta como comportamento produtivo. Ativação produtiva somente depois de avaliação controlada com sessões longas.

### P5 — Subagentes

A1-A3: reserva atômica/cancelamento/worktree isolation, cleanup/proibição de commit após falha e resultados completos com espera orientada a eventos. Nenhuma validada; não alterar modelo configurado pelo usuário.

### P6 — Performance e arquitetura

| Unidade | Estado inicial | Próximo marco |
|---|---|---|
| P1 EventStore consultas/índices | Parcial | somente retomar se indispensável; polling/consultas críticas ainda têm residuals medidos |
| P2 hashing assíncrono seguro | Bloqueado | exige redesign async sem enfraquecer anti-stale/TOCTOU |
| M1 decomposição PiSdkRuntime | Parcial | `BackgroundChildTasks` passou a controlar reservas e notificações. A coordenação e a persistência continuam em `PiSdkRuntime`. |
| M2 pipeline único/ownership Rust produtivo | Parcial | novas fatias shadow suspensas; medir tráfego/responsabilidades produtivas migradas |

### P7 — CI e avaliação de inteligência aplicada

| Unidade | Estado inicial | Próximo marco |
|---|---|---|
| E1 CI de crates/plataformas/packaging | Parcial | ampliar testes executados, cfgs Windows/macOS, link e smoke packaged |
| E2 PraxisBench/baseline real | Parcial | harness+corpus v1/v2 implementados (9 tarefas), baseline nunca executado; inferência credential-free local provada em CI nos runs `48335428551`/`48353197252`; dimensão Praxis-side executável sem credencial; bloqueio residual restrito ao braço Codex/frontier de EVAL-08/09 |

## PraxisBench

O benchmark deve comparar Pi SDK sem harness, Praxis baseline, Praxis candidato e Codex em ambiente comparável, usando o mesmo modelo/esforço sempre que possível. Métricas mínimas: conclusão correta, qualidade, regressões, tokens, custo, latência, intervenções humanas, recuperação autônoma, chamadas redundantes, precisão de memória, RAM/CPU e falsos positivos/negativos do Verifier-First.

A execução Praxis-side com inferência real local é tecnicamente executável sem credencial, mas o baseline ainda não foi executado. O bloqueio residual de credencial/provedor restringe-se ao braço Codex/frontier de EVAL-08/09 e a comparações com modelos representativos de produção. Nenhuma superioridade sobre Codex pode ser declarada sem comparação controlada.

## Sequência operacional imediata

1. Validar independentemente o backlog `Implementado sem evidência` (C2-C7, X1) antes de qualquer crédito adicional.
2. Atacar os residuais de S2/S3/S5 sem misturar sandbox, CDP/browser e keychain/CSP.
3. Preservar S1/S4/S6/S7/S8/R4/R5/R6/Q4 com regressões diferenciais.
4. Manter PraxisBench credentials-agnostic avançando em paralelo, sem fabricar evidência.
5. Atualizar a contagem das 40 unidades somente quando houver evidência vinculada a SHA; registrar bloqueios externos sem declarar conclusão.
