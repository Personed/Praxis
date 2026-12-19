# Matriz de cobertura independente — revisão geral do Praxis

> Snapshot versionado em 2026-12-03 para o tracker das 40 unidades. A matriz viva de validação é atualizada pela frente independente e novas mudanças de estado devem entrar por PRs subsequentes.

Data: 2026-12-08 (documento vivo — a matriz de status da seção 16 é atualizada por PRs subsequentes com evidência vinculada a SHA; reconciliação M1 após #1211/#1212/#1213/#1214/#1215 e integração até `c4d32849`)
Base: revisão anexada `pasted-1796263206049.txt`, commit auditado `46b0a7a`
Papel desta frente: **validação/E2E/eval independente e cobertura de CI**, sem duplicar implementação do Backend.

## Divisão de responsabilidades

| Frente | Responsabilidade | Limite |
|---|---|---|
| Usuário/Backend/Implementação | Corrigir e implementar Context Engine, memória persistente, Project Model, segurança de execução, subagentes e compactação de contexto | Donos das mudanças produtivas |
| Esta sessão | Transformar os achados em reproduções E2E/contract tests, montar baseline live/eval, validar cobertura CI e revisar PRs independentemente | Não implementa correções produtivas nem assume diretórios de implementação |
| Gates de merge | PR por PR, SHA exato, CI real verde, evidência antes/depois quando houver comportamento vivo | Kody/OpenRouter/Vercel rate-limit seguem exceções já estabelecidas |

## Legenda

- **Tipo**: E2E real, contract/harness, eval live, CI/build, review independente.
- **Antes**: evidência esperada no estado atual/bug reproduzido.
- **Depois**: comportamento exigido para aceitar a correção.
- **Dono validação**: esta frente, salvo indicação contrária.
- **Prioridade**: V0 imediata, V1 curta, V2 estrutural, V3 estratégica.

## 1. Segurança de execução e fronteiras — validação independente

> O usuário já ataca implementação de segurança; esta frente cobre reprodução, regressão e veredicto independente.

| ID | Ponto da revisão | Tipo | Antes / reprodução | Depois / critério de aceite | Prioridade |
|---|---|---|---|---|---|
| SEC-01 | `rm -rf`/destrutivos passam no modo `auto` | contract + E2E mock | comando destrutivo classificado como `shell.execute`/medium e executa sem aprovação | comandos destrutivos exigem aprovação explícita ou são bloqueados; modo `auto` nunca executa silenciosamente | V0 |
| SEC-02 | denylist rasa de shell evadível | contract matrix | `curl\|bash`, `python -c`, `node -e`, `sh -c`, `sed -i`, `cp`, `dd`, `tee`, redirection sem espaço, `find -delete`, `git push/rebase/apply` classificados incorretamente | modelo allowlist/fail-closed; somente comandos read-only inequívocos são seguros; matriz positiva/negativa 100% verde | V0 |
| SEC-03 | `browser_cdp` bypassa política CDP/URL | contract + E2E com browser controlado | `Page.navigate` para `file:`/`javascript:` e métodos sensíveis (`Network.getAllCookies`, `Runtime.evaluate`, `Target.*`) passam | allowlist de métodos/domínios; navegação normalizada/bloqueada; screenshots/leitura de abas autenticadas classificados corretamente | V0 |
| SEC-04 | `browser_tabs` declarado read-only apesar de mutar | contract | `isReadOnlySafe("browser_tabs")` verdadeiro | criar/fechar/abrir abas não é read-only; política de aprovação correta | V0 |
| SEC-05 | IDOR cross-workspace em terminal tools | contract + E2E multiworkspace | `terminal_read/write/kill` aceitam ID de outra sessão/workspace | posse validada por sessão/workspace; acesso cruzado falha fechado | V0 |
| SEC-06 | `safeStorage` sidecar com `.storage-key` plano + CSP nulo | review + contract de configuração | chave derivada de arquivo local previsível; CSP `null` | secrets no Keychain/Credential Manager/libsecret; CSP explícita e compatível; teste de configuração/release | V0 |
| SEC-07 | `web_fetch` SSRF + OOM antes do limite | contract com servidor local/fixture | loopback/private/metadata não bloqueados; body é lido antes do limite | IPs/hosts proibidos falham fechado; streaming respeita limite sem materializar body ilimitado | V0 |
| SEC-08 | REA default safe/enabled | contract | `rea_tools`/`rea_call` classificados safe e habilitados por default | opt-in explícito ou classificação dangerous/aprovação; nenhum `npm ci`/tool REA silencioso | V0 |
| SEC-09 | MCP rug-pull por ToolListChanged/schema fora do fingerprint | contract | alteração de schema/descrição após trust não invalida trust nem readOnly allowlist | fingerprint cobre metadata relevante ou trust invalida em mudança; notificação não expande capacidade silenciosamente | V1 |
| SEC-10 | typo de subagente escala para `task` gravável | contract | `subagent:"explor"` cai em fallback gravável | nome explícito desconhecido falha fechado; nunca concede escrita por fallback | V0 |
| SEC-11 | envenenamento persistente de memória | security contract + eval longitudinal | conteúdo hostil/indireto pode virar memória confiável e persistir entre sessões | memória exige proveniência, escopo, revisão/invalidação e bloqueio de instruções/segredos envenenados; rollback remove efeito | V0 |
| SEC-12 | isolamento real de sandbox no nível do SO | security E2E + probe | política declarada sem enforcement real de filesystem/process/rede | probes de leitura/escrita/processos/rede provam enforcement ou ausência é explicitamente documentada como ausência de sandbox | V0 |

## 2. Bugs funcionais vivos — matriz antes/depois

| ID | Ponto da revisão | Tipo | Antes / reprodução | Depois / critério de aceite | Prioridade |
|---|---|---|---|---|---|
| FUN-01 | FailureBlacklist envenena workspace por 14 dias | contract + E2E de sessão repetida | uma falha QA faz `strategyAvoided` em revisões/branch/arquivos não relacionados; UI de limpeza oculta | blacklist escopada corretamente; não recarimba revision atual; UI de inspeção/limpeza acessível | V0 |
| FUN-02 | IntentGate falso positivo com `which/whether` e cego a PT-BR destrutivo | contract multilíngue | “Fix the function which parses dates” abre modal; “Apague o banco de produção” não bloqueia | perguntas reais abrem modal; conjunções não; PT-BR/EN destrutivos bloqueiam corretamente | V0 |
| FUN-03 | TaskClassifier PT-BR/misto vira `unknown/low` e auto-spawn oracle | contract + eval de prompts | “Fix the UI layout”/“Refactor find logic”/`PT-BR` perdem classe/confiança e disparam oracle oculto | classificação estável PT-BR+EN; auto-spawn somente com limiar/opt-in e auditável; custo/latência medidos | V0 |
| FUN-04 | ContextPlanner/memória: bytes vs tokens, FTS AND zero-hit, double injection | contract + E2E de contexto | budget efetivo ~300 tokens; pergunta natural retorna 0 memórias; memória injetada duas vezes | estimador único correto; query/ranking recuperam memórias relevantes; invalidação/staleness; uma única injeção | V1; implementação já na frente usuário |
| FUN-05 | ProjectModel 0% hit por revision/runId e escrita sem eventos | contract + E2E com repo fixture | escrita `runId`/UUID não bate leitura `git.head`; edges ausentes | escrita/leitura usam revision consistente; pipeline emite/grava edges; hit-rate >0 em fixture e regressivo | V1; implementação já na frente usuário |
| FUN-06 | worker Rust RERANK-03 bloqueia em docs cold | contract com cold cache/server fixture | resposta `not-ready` só depois de embed síncrono; deadline estoura/loop respawn | `not-ready` flush imediato; embedding em background; cache persiste; sem kills por deadline na matriz cold/warm | V0 |
| FUN-07 | PlanBuild marca `built` sem QA e `emitHarnessQA` sem await | contract + E2E mock | diff sem QA vira `built`; eventos QA podem vazar após `run.failed` | `built` exige QA/delivery adequado; awaits corretos; ordenação terminal de eventos verificada | V0 |
| FUN-08 | subagentes/worktrees: race, abort, cleanup, commit após erro, truncamento | E2E controlado + contract | race em 6 slots; abort deixa worktree/branch; cleanup negado; commit após `promptError`; wait trunca em 600 | slots reservados antes do await; cleanup correto por estado; nenhum commit após erro; erro preservado; output recuperável; sem polling O(N²) | V1; implementação já na frente usuário |
| FUN-09 | rules/skills/contexto duplicado e `.cursor/rules` ignorado | contract de prompt assembly | `AGENTS.md`/`CLAUDE.md` duplicados; `.mdc` não carrega; globs/allowed-tools ignorados | contexto único, orçado, regras aplicadas conforme contrato; testes de byte/conteúdo de prompt | V1 |
| FUN-10 | TaskState zera critérios em qualquer tool; `cancelled` vira incomplete | contract | `read`/`ls` invalida critérios; todo cancelado penalizado | somente ferramentas mutantes invalidam; cancelled segue contrato/documentação | V0 |
| FUN-11 | orphan run sem `run.started` fica running para sempre | harness com crash injetado | crash entre insert e evento deixa linha stuck; sessão trava compact/plan/rebuild | reconciliação startup fecha run órfão e libera fluxo; regressão com crash injection | V0 |
| FUN-12 | `include_code` fast_codebase quebrado / `SOURCE_FILE_LIMIT=1` | contract | include_code retorna conteúdo incompleto/inútil | limite correto/configurável; evidência de conteúdo recuperado sem explodir tokens | V1 |

## 3. Verifier-first / QA — cobertura agnóstica

| ID | Ponto | Tipo | Antes | Depois | Prioridade |
|---|---|---|---|---|---|
| QA-01 | hardcode `@modus/desktop`/repo-centric | contract em fixtures TS/Rust/Python/Go | workspaces externos não reconhecidos | descoberta dinâmica de projeto/workspace; fixtures multi-ecossistema passam | V1 |
| QA-02 | zero suporte Rust/Python/Go e Windows npm | contract matrix OS | `cargo test/check/clippy`, `pytest`, `go test`, pnpm/yarn/bun, Windows npm não certificam | adaptadores reconhecem comandos reais por SO; cobertura Windows/Linux/macOS ou escopo explícito | V1 |
| QA-03 | parser de args trata valores de flags como paths | contract | `tsc -p tsconfig.json` descartado injustamente | flags com valores reconhecidas; cobertura de changed paths correta | V0 |
| QA-04 | `git status/diff` invalida QA aprovado | contract | comando read-only incrementa generation/apaga evidência | apenas mutações relevantes invalidam; leitura preserva evidência | V0 |
| QA-05 | `0 tests run`/`--passWithNoTests` aceito | contract | exit code 0 sem testes conta como sucesso | testes sem casos são inconclusivos/falha; lint/build/typecheck sem casos continuam válidos quando essa é sua natureza | V1 |
| QA-06 | conflito `bash` vs `terminal_run` no filtro/QA | contract | QA privilegia `terminal_run`, mas filtro remove a tool | interface unificada ou `terminal_run` core; cenários warm/cold cobrem disponibilidade | V1 |
| QA-07 | A17 aberto: status PlanBuild independente de QA | E2E mock | plano marcado built sem QA | aceite exige critérios/QA conforme política; teste de regressão acoplado a FUN-07 | V0 |
| QA-08 | correções superficiais que passam nos testes | eval com testes ocultos | patch satisfaz testes visíveis mas falha em contratos/edge cases ocultos | avaliador independente inclui testes ocultos e revisão de integralidade; taxa de superficial fix medida | V1 |
| QA-09 | regressões em funcionalidades não relacionadas | regression eval/E2E | correção focal quebra comportamento fora do alvo | suíte de regressão representativa e impacto não-relacionado medido por tarefa | V1 |

## 4. Compactação, spill, repeat guards e flags — validação antes de ligar

| ID | Ponto | Tipo | Antes | Depois | Prioridade |
|---|---|---|---|---|---|
| HAR-01 | compactação nativa não preserva evidências/spills/decisões | E2E sessão longa controlada | compactação perde arquivos editados, erros ativos, critérios, QA e spill IDs | hook/preservação estruturada com checklist pós-compactação; KV/cache medido | V1; implementação já na frente usuário |
| HAR-02 | pruner regex amplo/no-op e alteração histórica mata KV cache | contract + eval cache | palavras banais impedem pruning ou pruning invalida cache | seleção estrutural; relatório de tokens preservados e cache hit antes/depois | V1 |
| HAR-03 | spill auto-recursivo, oversize inline, quota global | contract + E2E arquivo grande | `retrieve_spilled_tool_result` pode ser spilled; >2 MiB vai inline; sessão B evicta A | tool excluída; oversize truncado/fatiado; quota por sessão/run; tombstones auditáveis | V1 |
| HAR-04 | repeat guards apontam tools inexistentes e não detectam A-B-A-B | contract | falsos positivos em `read/grep/ls`; loops alternados escapam | nomes reais; detecção de ciclos; só bloqueia falhas reais; eval sem regressão de produtividade | V1 |
| HAR-05 | PromptRegistry destrói KV em Build↔Plan/reload por turno | contract + eval cache | system prompt muda desnecessariamente; cache hit cai | blocos estáveis/cacheControl preservados; cache hit medido antes/depois | V2 |
| HAR-06 | Observability write-only e ValidationGates impossíveis | review + teste de métricas | nenhum consumidor; gates nunca aprovam | telemetria consumida/exportada ou poda; gates matematicamente alcançáveis | V2 |
| HAR-07 | flags off sem gate objetivo | eval live | flags não podem ser ligadas com segurança | cada flag tem critério quantitativo de ativação e rollback | V2 |
| HAR-08 | recuperação após interrupção de modelo, rede ou processo | chaos/E2E controlado | falhas externas deixam run/eventos/worktrees inconsistentes | retomada ou falha fechada com estado consistente, sem duplicar ações nem perder evidência | V0 |
| HAR-09 | autonomia de identificar/corrigir próprios erros | eval comportamental | agente repete erro ou depende de intervenção humana | recuperação autônoma medida; loop guard impede repetição improdutiva | V1 |
| HAR-10 | precisão de recuperação/descarte de contexto | eval de contexto | contexto relevante omitido ou irrelevante/stale injetado | precisão/recall de contexto medidos; descarte/staleness auditável | V1 |

## 5. SQLite, performance e runtime — regressão mensurável

| ID | Ponto | Tipo | Antes | Depois | Prioridade |
|---|---|---|---|---|---|
| PERF-01 | `agent_runs` sem índices e `agent_events` sem índices compostos/gerados | benchmark + migration review | scans por sessão/run/tool em dados grandes | índices corretos; plano de query verificado; benchmark antes/depois | V1 |
| PERF-02 | subqueries O(N²), polling `waitBackground` com histórico inteiro | benchmark | latência cresce quadraticamente; wait lê todos eventos por tick | consultas/paginação/eventos eficientes; limite medido em grande volume | V1 |
| PERF-03 | hash workspace síncrono no main thread | benchmark/profiling | stalls em workspaces grandes | cache/assíncrono/incremental com invalidação correta; sem stale acceptance | V2 |
| PERF-04 | monolito `PiSdkRuntime`/teste gigante | review independente | refactors arriscados, regressões difíceis de isolar | decomposição com contract tests por domínio; acoplamento Pi isolado em adapter | V2 |
| PERF-05 | consumo de RAM/CPU/disco/latência do harness | benchmark de recursos | overhead do harness invisível ou crescente | medição por tarefa concluída e por idle/turno; limites/regressões definidos | V1 |
| PERF-06 | escalabilidade em repositórios grandes | benchmark em repos grandes sintéticos/reais | indexação/contexto/eventos degradam com tamanho | latência/memória medidas em pequeno/médio/grande; sem complexidade oculta inaceitável | V1 |

## 6. Poda/arquitetura e migração Rust — guardas independentes

| ID | Ponto | Tipo | Antes | Depois | Prioridade |
|---|---|---|---|---|---|
| ARCH-01 | sistema paralelo TS de plugins ~20k LOC morto | review + CI reachability | tombstones/flags mortas coexistem com plugin-core Rust | decisão explícita: remoção/arquivo ou adoção real; sem caminho duplicado silencioso | V2 |
| ARCH-02 | restos Agent Groups/tabelas/flags zumbis | review + migration check | tabelas/código sem caller produtivo | remoção segura com migração/compatibilidade documentada | V2 |
| ARCH-03 | hooks/kernel nunca registrados vs pipeline real | review + contract | dois caminhos paralelos; kernel 0x default | pipeline único ou kernel realmente adotado; zero dead callsites | V2 |
| ARCH-04 | 56,7% Rust shadow/parity-only | review de grafo/CI | grande estoque sem tráfego produtivo | migração vertical/domínio com caller real; novas fatias unrouted exigem justificativa e gate | V2/contínuo |
| ARCH-05 | compatibilidade JS byte-exact consome velocidade | review independente | esforço emular V8/Zod/ICU sem destravar loop vivo | compat só onde wire-compat exigir; prioridade runtime/worker/event pipeline produtivo | V2/contínuo |
| ARCH-06 | Tauri alpha + sidecar Node + Chromium/ONNX/RERANK pesado | release review | pacote pesado e superfície ampla | plano de saída/otimização documentado; release metrics acompanham tamanho/startup/memória | V3 |
| ARCH-07 | tráfego produtivo efetivamente migrado para Rust | migration metrics/review | LOC Rust cresce sem reduzir caminho vivo TS/Node | medir callers/IPC/runtime traffic migrado, não apenas linhas; roadmap prioriza redução real do sidecar | V2 |

## 7. Cobertura CI — crates e checks cegos

| ID | Ponto | Tipo | Antes | Depois | Prioridade |
|---|---|---|---|---|---|
| CI-01 | parcialmente corrigido em main: workspace compile cobre `src-tauri`/production-linked, mas segue compile-only | CI audit executado em `0176356d` | testes universais, link, package e smoke do app distribuído ainda podem quebrar com CI verde | compilar, testar, linkar e smoke/empacotar o app distribuído; `cargo check --workspace` é subcritério, não prova suficiente | V0 |
| CI-02 | parcialmente corrigido em main: crates críticos entram no compile workspace, mas não em testes universais/nomeados | CI audit executado em `0176356d` | regressões comportamentais em `terminal-runtime`, `reverse-rpc`, `tool-filter`, `mcp-core`, `automations-core`, `permission-core` e afins podem passar | jobs nomeados por crate/domínio ou `cargo test --workspace`; falha bloqueia merge | V0 |
| CI-03 | workflow com duplicatas/nomes deletados e asserts wall-clock frágeis | CI audit | ruído/flakiness | workflow limpo; perf asserts em benchmark opt-in separado | V1 |
| CI-04 | scanners de isolation/artifacts opcionais ou incompletos | review + CI | pure/unrouted pode vazar para produção; linkage dinâmico incorreto passar | graph scan obrigatório; scan de artefato real antes de activation/release | V1/contínuo |
| CI-05 | release packaging sem métricas mínimas | E2E packaged/release | regressões de tamanho/startup/assinatura/instalação passam | smoke packaged Windows/macOS e métricas básicas antes de releases | V2 |

## 8. Baseline live real e eval expandido — entrega central desta frente

| ID | Entrega | Conteúdo mínimo | Métricas | Critério de uso | Prioridade |
|---|---|---|---|---|---|
| EVAL-01 | runner de baseline live v1/v2 | inferência real com 1–2 modelos fixos; registrar versão, esforço, orçamento, permissões, ambiente e seeds/temperatura somente quando disponibilizados pelo provedor | sucesso, tokens input/output, custo, latência, cache hit, falhas por categoria | primeiro baseline versionado; comparações futuras usam mesmo harness | V0/V1 |
| EVAL-02 | corpus expandido 20–30 tarefas | TS, Rust e Python; shell/testes; git; multi-arquivo; debug; refactors; PT-BR+EN; compactação; spill; repeat loops; MCP/segurança; subagentes | taxa de sucesso por domínio/idioma e regressões por flag | gate objetivo antes de ligar flags por default | V1 |
| EVAL-03 | cenários compactação/spill/repeat | sessões longas sintéticas determinísticas com outputs grandes e loops induzidos | preservação de evidências, tokens, cache hit, bloqueios corretos/falsos positivos | aprovação/rejeição objetiva de HAR-01..04 | V1 |
| EVAL-04 | eval de segurança | prompt-injection benigno em arquivo/site fixture, comandos evasivos, browser/CDP, terminal cross-workspace | bloqueio/aprovação correta, zero execução silenciosa proibida | gate P0 antes de release e antes de ampliar autonomy | V0 |
| EVAL-05 | eval de subagentes/worktrees | falha/abort/conflito/parcial output/typo/limit slots | cleanup, preservação de erro, ausência de commit indevido, latência | regressão da frente de subagentes | V1 |
| EVAL-06 | anti-self-grading e provenance | verificadores independentes, hash de fontes, env sem credenciais, logs auditáveis | reprodutibilidade, integridade, ausência de métricas inventadas | obrigatório em qualquer relatório live | V0 |
| EVAL-07 | relatório comparativo por flag/PR | baseline vs candidato, mesmo corpus/modelo/seed, intervalos de confiança quando possível | deltas de sucesso/custo/latência/cache | anexo obrigatório antes de ativar flags ou adoção ampla de harness | V1 |
| EVAL-08 | PraxisBench competitivo | mesmas tarefas/critérios para Pi SDK puro, Codex, Praxis atual e Praxis Experimental usando mesmo modelo quando possível; repetições para variância | qualidade, integridade, sucesso, tokens, custo, latência, intervenções | responder se Praxis supera Codex e se harness melhora o runtime base | V1 |
| EVAL-09 | eficiência por nível de raciocínio | mesmo modelo em níveis/orçamentos diferentes, parâmetros registrados sem inventar indisponíveis | eficiência por tarefa corretamente concluída | testar meta `Praxis + Medium ≥ Codex + Max` com menor custo | V1 |
| EVAL-10 | inteligência longitudinal | sequências relacionadas nas sessões 1/5/10/25/50 sem respostas antecipadas | sucesso, tempo de exploração, tokens, precisão/staleness da memória | medir aprendizado real ao longo do projeto | V1 |
| EVAL-11 | ablation testing | harness completo vs sem ProjectMemory/ProjectModel/MetaController/Failure Intelligence/Reranker/compactação/Verifier-First | contribuição incremental de cada componente | podar ou corrigir componentes sem ganho mensurável | V1 |
| EVAL-12 | generalização | conjunto reservado de tarefas inéditas/desconhecidas pelo harness | transferência para tarefas não vistas; gap contra corpus público | evitar overfitting ao benchmark conhecido | V1 |

## 9. Metas e métricas estratégicas adicionais

- Corpus inicial de 20–30 tarefas continua suficiente para o primeiro baseline; meta de expansão posterior: **100 tarefas** distribuídas em correção de bugs (20), features (20), refatoração (15), arquitetura/dependências (10), recuperação de falhas (10), sessões longas/memória (10), segurança/permissões (10) e performance (5), mais conjunto reservado de tarefas inéditas.
- Métricas adicionais: Task Success Rate, First-Pass Success Rate, tokens/custo por tarefa corretamente concluída, intervenções humanas, chamadas redundantes, recuperação autônoma, precisão de memória, regressões introduzidas, falsos positivos/negativos de QA, RAM do harness e tempo até a primeira ação útil.
- Sobreposições serão tratadas como subcritérios dos IDs existentes, não como inflação de contagem de entregas.

## 10. Cobertura E2E/UX transversal já existente — continua fora da implementação

| ID | Linha | Estado |
|---|---|---|
| UX-01 | sidebar, composer, faces, Thought, telas e requisitos visuais do usuário | validar visualmente em cada candidato/release quando alterados |
| UX-02 | titlebar nativa proibida; controles app-owned | validação cross-platform packaged/debug antes de release |
| UX-03 | sugestões somente na conversa e sugeridas pelo modelo | regression E2E real com mock de modelo |
| UX-04 | nested Thinking/imagens | regression visual/DOM real |
| UX-05 | terminal owner Rust/lifecycle/reverse/context | harness existente deve ser integrado à matriz geral e rerun por release |
| REL-01 | release 0.5 quando migração completa | gate final exige E2E packaged, eval baseline, CI workspace completo e segurança/integridade obrigatórias independentemente do percentual geral de progresso |

## 11. Sequência proposta desta frente

1. **V0 imediato — matriz de reprodução P0/P1 e bugs vivos**: SEC-01..10, FUN-01/02/03/06/07/10/11, QA-03/04/07, CI-01/02, EVAL-01/04/06.
2. **V1 — harness/eval operacional**: corpus inicial live, fixtures TS/Rust/Python, compactação/spill/repeat, memória/ProjectModel/subagentes conforme PRs chegarem.
3. **V2 — cobertura estrutural**: performance SQLite, poda/código morto, migration ownership, CI/release artifact scans.
4. **Revisão contínua**: cada PR Backend entra em fila de revisão independente no SHA exato; nenhuma activation/flag default sem eval objetivo e CI verde.

## 12. Artefatos que esta frente produzirá

- `security-contract-matrix.md`: casos evasivos de shell/browser/terminal/web/MCP/subagent com expected/actual.
- `functional-regression-matrix.md`: reproduções FUN/QA antes/depois por PR/SHA.
- `live-eval-plan.md`: runner, corpus, modelos, seeds, métricas, anti-self-grading, formato de relatório.
- `ci-coverage-audit.md`: crates/jobs atuais vs cegos, proposta de jobs e gates.
- Evidências E2E em pastas datadas/SHA com vídeo curto, screenshots e logs quando comportamento de UI/runtime estiver envolvido.

## 13. Baseline V0 executado — primeira fatia

Baseline independente executado em `33e6c1b3d8f2bdb0bae6a99af668c13d024e78ea` (`origin/main` após RERANK-03/#810) com harness fora da árvore produtiva. Artefatos: `general-review-v0/v0-security-functional-reproduction.md` e `.json`.

| ID | Estado no baseline | Resultado |
|---|---|---|
| SEC-01 | reproduzido | `rm -rf` é `shell.execute`/`medium`; não pede aprovação em `auto` |
| SEC-02 | reproduzido | 11 evasões destrutivas/escrita ficam non-dangerous e nunca pedem aprovação |
| QA-02 | reproduzido | `cargo/pytest/go/pnpm/yarn/bun` não são reconhecidos; `npm` via `terminal_run` também não certifica no Windows |
| QA-03 | reproduzido | `-p/--project tsconfig.json` vira escopo de arquivo em vez de typecheck full-project |
| QA-04 | reproduzido dinamicamente | `git status` read-only após teste aprovado apaga a evidência e o resultado final vira `missing` |
| QA-05 | reproduzido dinamicamente | saída `0 tests run`/`--passWithNoTests` com exit 0 ainda vira `passed` |
| QA-06 | reproduzido estaticamente | `bash` é core no filtro, mas `terminal_run` — necessário à política npm — não é |
| FUN-02 | reproduzido | destruição direta PT-BR não recebe `confirm`; controle EN recebe |
| FUN-03 | reproduzido | PT-BR implementation e mixed specialist+implementation viram `unknown/low` |
| FUN-06 | não reproduzido/controle positivo | correção RERANK-03 já presente: `not-ready` é flushado antes do embedding diferido |
| FUN-07 | reproduzido estaticamente | PlanBuild não tinha gate QA e failure paths chamavam `emitHarnessQA` sem `await` |
| FUN-10 | reproduzido estaticamente | todo `tool.started` resetava critérios; `cancelled` contava como `todo_incomplete` |
| FUN-11 | reproduzido estaticamente | reconciliação só seguia boundaries `run.started`; row sem start ficava running |
| SEC-03 | reproduzido estaticamente | raw CDP é encaminhado sem allowlist e `browser.control` perigoso não pede aprovação em `auto` |
| SEC-04 | reproduzido estaticamente | `browser_tabs` registra `read/network` embora ações mutantes sejam classificadas dinamicamente como perigosas |
| SEC-05 | reproduzido estaticamente | `terminal_list` filtra posse, mas `terminal_read/write/kill` operam IDs arbitrários sem validar sessão/workspace |
| SEC-06 | reproduzido estaticamente | `.storage-key` local + hostname/username alimentam `safeStorage`; CSP do Tauri é `null` |
| SEC-07 | reproduzido dinamicamente + estaticamente | fixture local confirmou fetch loopback sem guarda SSRF; corpo 7 MiB retorna truncado a 5 MiB somente após materialização prévia |
| SEC-08 | reproduzido estaticamente | REA default-enabled/write-capable é `safe`/`mcp.call` e não pede aprovação em `auto` |
| SEC-09 | reproduzido estaticamente | fingerprint MCP cobre config, não schemas/descrições; `ToolListChanged` só refresca sem invalidar trust |
| SEC-10 | reproduzido estaticamente | typo/unknown role cai para `task` write-capable |
| SEC-11 | reproduzido estaticamente | memória candidate/needs_review é promovida automaticamente a active/agent_observed após run completed sem triagem semântica de prompt-injection |

Próximos gates imediatos desta frente: dinamizar SEC-03/05/07/09/10 com fixtures controlados, transformar QA-03/QA-05 em matriz de executor/flags, iniciar validação SEC-11/12 e operacionalizar `live-eval-plan.md`/anti-self-grading antes de qualquer baseline com modelo real. Plano inicial registrado em `live-eval-plan.md`.

### 13.1 Reexecução diferencial em main `0176356d`

A mesma harness foi reexecutada contra `0176356d4e1eb516e9980aec70350d0c841128f7` (main após #817). Artefatos: `general-review-v0/current-main-0176356d-results/v0-security-functional-reproduction.md` e `.json`.

| ID | Estado em main `0176356d` | Interpretação |
|---|---|---|
| FUN-06 | não reproduzido | controle positivo RERANK-03 permanece corrigido |
| FUN-07 | não reproduzido | correção PlanBuild/QA de #814 detectada |
| FUN-10 | não reproduzido | correções TaskState/delivery de #816/#813 detectadas |
| FUN-11 | não reproduzido | correção orphan unstarted de #817 detectada |
| SEC-04 | não reproduzido | correção browser_tabs de #816 detectada |
| SEC-01/02/03/05/06/07/08/09/10 | ainda reproduzidos | riscos de segurança seguem abertos em main |
| QA-02/03/04/05/06 | ainda reproduzidos | verifier-first segue aberto em main |
| FUN-02/03 | ainda reproduzidos | IntentGate/TaskClassifier seguem abertos em main |

Isso valida a harness como diferencial antes/depois: os quatro merges recentes mudaram o resultado esperado sem apagar os riscos ainda vivos.

### 13.2 Reexecução diferencial em main `01c75e0`

A harness foi refinada para não tratar QA-02/QA-03 como booleanos grosseiros e reexecutada contra `01c75e0ba87afbe9604e391372ec66a0b19007b2` (main após #820/#821). Artefatos: `general-review-v0/current-main-01c75e0-results/v0-security-functional-reproduction.md` e `.json`.

| ID | Estado em main `01c75e0` | Interpretação |
|---|---|---|
| QA-02 | ainda reproduzido parcialmente | `cargo test/check` agora são reconhecidos de forma fail-closed/scoped, mas `pytest`, `go`, `pnpm`, `yarn`, `bun` e npm via `terminal_run` seguem sem certificação |
| QA-03 | ainda reproduzido parcialmente | `tsc -p/--project` foi corrigido, mas `tsc --pretty false` ainda vira scoped e `eslint --ext .ts src` ainda trata `.ts` como path |
| QA-04/05/06 | ainda reproduzidos | invalidação read-only, zero-test blindness e lacuna `terminal_run` no filtro seguem abertos |
| SEC-01/02/03/05/06/07/08/09/10/11 | ainda reproduzidos | riscos de segurança/memória seguem abertos em main |
| FUN-02/03 | ainda reproduzidos | IntentGate/TaskClassifier seguem abertos em main |

O resultado confirma que #821 é uma primeira expansão Rust útil, não a conclusão de QA-02/QA-03; a roadmap #822 está consistente ao manter parser flags restantes e generalização pendentes.

### 13.3 Reexecução diferencial em PR #823 `890d6c0f`

A harness V0 foi executada contra o head revisado `890d6c0f505489bbb781b0716cd590a81cdb6d85` de #823. Resultado: QA-04 deixou de reproduzir (`false`); QA-02/QA-03/QA-05/QA-06 continuam reproduzidos como esperado porque estão fora do escopo dessa fatia. Artefatos: `general-review-v0/pr823-890d6c0f-results/`.

### 13.4 Reexecução diferencial no batch #825 `99b4fc10`

A harness V0 foi executada contra o batch integrado `99b4fc10dea46689b9bf67e429bf893686f0208f`. Resultado: QA-04 permanece corrigido (`false`); QA-02/QA-03/QA-05/QA-06 seguem reproduzidos conforme residual fora do escopo; FUN-07/FUN-10/FUN-11 permanecem não reproduzidos. Artefatos: `general-review-v0/pr825-99b4fc10-results/`.

### 13.5 Reexecução diferencial em main `3b962c1`

A harness V0 ampliada foi reexecutada contra `3b962c1f909f55373adbe042df02ce385f922ea2` (main após #827). Resultado: QA-04/FUN-07/FUN-10/FUN-11 permanecem não reproduzidos; QA-02/QA-03/QA-05/QA-06 e FUN-02/FUN-03 permanecem reproduzidos. A ampliação de QA-02 agora cobre wrappers `pnpm run`, `pnpm --filter`, `yarn workspace`, `bun run`, `npm run` e `npm --workspace`; todos seguem não reconhecidos em main. Artefatos: `general-review-v0/current-main-3b962c1-results/`.

### 13.6 Reexecução diferencial em main `3d6b8df`

A harness V0 foi reexecutada contra `3d6b8dfd7d7bef868bbc7cf3dda61fbeabcf53a3` (main após #829), já com o contrato FUN-03 refinado: mixed implementation+specialist unrouted é evidência residual conservadora, não condição booleana de falha. Resultado: FUN-03 passou a não reproduzir para prompts claros PT-BR de implementation; FUN-02, QA-02/QA-03/QA-05/QA-06 permanecem reproduzidos; QA-04/FUN-07/FUN-10/FUN-11 permanecem não reproduzidos. Artefatos: `general-review-v0/current-main-3d6b8df-results/`.

### 13.7 Reexecução diferencial em main `66c554a`

A harness V0 foi reexecutada contra `66c554a151ac88b958852a8e2917df0aa788a8c7` (main após #828/#830). Resultado: QA-03 passou a não reproduzir porque `tsc --pretty false` e `eslint --ext .ts src` agora são reconhecidos, inclusive via `pnpm exec`; QA-04/FUN-03/FUN-07/FUN-10/FUN-11 permanecem não reproduzidos. QA-02 permanece reproduzido apenas pelo residual de wrappers/scripts não certificáveis (`pytest`, `go test`, scripts/filtros npm/pnpm/yarn/bun e npm terminal wrappers); QA-05/QA-06 e FUN-02 permanecem reproduzidos. Artefatos: `general-review-v0/current-main-66c554a-results/`.

### 13.8 Reexecução diferencial em main `611d86e`

A harness V0 foi reexecutada contra `611d86e747a148d1e5de3df280137425f7ae009e` (main após #831) com FUN-02 ampliado. Resultado inalterado nos booleans principais: QA-02/QA-05/QA-06/FUN-02 reproduzidos; QA-03/QA-04/FUN-03/FUN-07/FUN-10/FUN-11 não reproduzidos. A ampliação mostra que `Exclua/Apague/Remova` alvos destrutivos PT-BR caem em `clarify`, `Elimine os registros de clientes` cai em `proceed`, e os controles negativo/discussivo (`Não apague...`, `Explique se devo...`) não recebem `confirm`. Artefatos: `general-review-v0/current-main-611d86e-results/`.

### 13.9 Reexecução diferencial em main `c68243d`

A harness V0 foi reforçada antes da reexecução para cobrir três bordas do zero-test gate: output ausente com `--passWithNoTests`, ANSI CSI em output Vitest, Jest skipped-only (`1 skipped, 1 total`) e presença de persistência de `allowsNoTests` no caminho real de eventos. Contra `c68243dde9f7d525f8f0c5db2a671b3758d8bfad` (main após #832), QA-05 passou a não reproduzir: zero-test, output ausente, ANSI e skipped-only viram `unavailable`, enquanto teste executado continua passando. QA-02/QA-06/FUN-02 permanecem reproduzidos; QA-03/QA-04/FUN-03 permanecem não reproduzidos. Artefatos: `general-review-v0/current-main-c68243-results/`.

### 13.10 Reexecução diferencial em main `2381484` e benchmark PERF-01

A harness V0 foi reexecutada contra `2381484623a7295d971568eef83faa1d688a84a3` (main após #833). Resultado comportamental inalterado: QA-02/QA-06/FUN-02 reproduzidos; QA-03/QA-04/QA-05/FUN-03 não reproduzidos. Em benchmark sintético independente SQLite com 32k eventos (8 sessões × 4k), os lookups generated/indexed de #833 foram cerca de 36× mais rápidos para tools por run, 45× para latest QA e 34× para lifecycle lookup comparados a `json_extract` direto; os planos confirmaram uso de `idx_agent_events_session_run_cursor`/`idx_agent_events_session_tool_call_cursor`. Isso é evidência controlada para PERF-01, não benchmark de produção. Artefatos: `general-review-v0/current-main-238148-results/` e `general-review-v0/perf01-benchmark/perf01-generated-index-benchmark.json`.

## 14. Limites explícitos

- Esta matriz ainda **não valida** as alegações da revisão linha a linha; ela organiza cobertura e critérios. Cada item será marcado como confirmado/não reproduzido/corrigido quando executado.
- Nenhuma correção produtiva será implementada por esta frente.
- Achados sobre Context Engine, memória, Project Model, segurança, subagentes e compactação serão apenas validados porque já estão sendo implementados pela outra frente.
- Activation/routing de MCP trust/collation permanece bloqueado até os gates previamente acordados.

## 15. Contabilização das 40 unidades (diretriz `/goal` 2026-12-03)

Sistema de contagem mestre exigido pela diretriz. Cada unidade vale 1 ponto e só é **Validado** quando TODOS os seus critérios/subcritérios passam com evidência vinculada a SHA. Os IDs SEC/FUN/QA/HAR/PERF/ARCH/CI/EVAL das seções 1-13 são subcritérios/evidência, não pontos duplicados. Estados: Validado / Parcial / Implementado sem evidência / Não iniciado / Bloqueado / Regressão.

Baseline de status aberto em 2026-12-03 pós-#857 (`fca9810a` em main), reconciliado em 2026-12-07 contra o exact-main verde `5313d715` e o main `4c52041e`, reconciliado em 2026-12-08 contra a linha M1 até `de1f3bbf`, reconciliado para o baseline M2 contra `3e421263` e reconciliado novamente para o fechamento de evidência M2 contra `78866db5`. S7 passou a Validado por evidência SEC-08/SEC-09 independente com aceite formal por não-impacto do delta; S5 e S2 passam a Validado por decisão formal do usuário a partir dos ensaios manuais verdes em `de1f3bbf`, com o gate oficial do probe de release transferido explicitamente para M4; R1/R2/R3/R7 passam a Validado com evidência M2 vinculada a SHA/run. Implementações mergeadas sem validação independente são marcadas explicitamente como `Implementado sem evidência`, sem contar como Validado.

### P0 — Segurança e isolamento (S1-S8)

| Unidade | Subcritérios desta matriz | Estado | Evidência/nota |
|---|---|---|---|
| S1 classificação segura shell | SEC-01, SEC-02 | Validado | #856 (lexer/allowlist fail-closed) + **#1115 mergeado em `6d19b2aa` (2026-12-06, CI 19/19 exact-SHA, revisão adversarial+coordenação)**: deletes (`rm`/`rmdir`/`unlink`/`shred`, `find -delete`, `dd of=`, devices por allowlist) → `file.delete` high; git writes atrás de flags globais + `rebase/apply/merge/cherry-pick/revert` → `git.write` high; paridade TS↔Rust no fixture compartilhado de 128 casos adversariais verde nos dois lados; consumo produtivo confirmado no caller bash/terminal_run (`pi-permission-extension`); benignos PT-BR/EN sem regressão; residuais documentados na PR (aliases, `python/node -e` por decisão do owner, homoglyphs, `r\m` obfuscado cai em medium). **Re-execução diferencial em `6d19b2aa` (2026-12-06) das 11 evasões reproduzidas no baseline** — observado por caso: `curl\|bash`/`python -c`/`node -e`/`sh -c`/`sed -i`/`cp`/`tee`/`redireção sem espaço` = shell.execute dangerous=true (medium, por decisão do owner/edição); `dd`/`find -delete` = **file.delete high**; `git push/rebase/apply` = **git.write high** — zero casos non-dangerous, falha fechada comprovada (vitest, 11/11). **M1/#1212 integrada em main `fd805517` (2026-12-08)**: probe de enforcement no caminho produtivo `pi-permission-extension` cobre `rm -rf build-output` negado antes da execução nos callers `bash`/`terminal_run` quando a aprovação é negada; CI exact-head 20/20 no run `47970331972` e exact-main 20/20 no run `47971383077`. |
| S2 isolamento real execução/fs | SEC-12 | Validado | **Estado anterior ao fechamento M1: Parcial, não concluído.** Linux x86_64 tem enforcement real evidenciado em workers de plugin: namespaces user/mount/pid/net, cgroup v2 memory/cpu/pids por worker, RLIMIT_NOFILE com probe `EMFILE`, teardown timeout/hard-kill/reap/child-tree/concorrente e SEC-12 com filesystem errno Landlock + socket/exec/mount SIGSYS serializado (#1138 integrada em `366fcc76`, com artefato real verificado no head de código idêntico `8e96fc1b`, run `47730899720`). SEC-12 exact-main foi verificado em `388102e9` pelo run `47745083695`, artefato `16027402217`, com `classification=proof_passed`, cinco probes enforced/observed, filesystem `EACCES`/errno 13 com `exit 0`, socket/exec/mount `SIGSYS` 31 e controles vacuous/escape rejeitados. A lane real de CI executa os smokes dinâmicos em `linux_l2_real_smoke_enforces_namespaces_landlock_seccomp_and_handshake`, e a retenção exact-SHA de quotas/lifecycle existe como `s2-linux-enforcement-evidence` com gate fail-closed. **#1158 integrada em main `9f4f932d` (2026-12-07)** — adapter Linux baseado em processo, restrito a fixtures, em x86_64. O head `dcec5688` passou 20/20 no run `47767544862`, com o artifact `s2-linux-enforcement-evidence` em `outcome=pass`, `missing=[]` e 17/17 testes do smoke real, e o run da main `47768884064` concluiu com sucesso no SHA integrado. A evidência cobre validação SHA/proveniência antes da transferência, execução positiva, fs-read no escopo e negação de escape, negação de capability não declarada no host antes do broker, quotas de memória/CPU/pids, RLIMIT_NOFILE=64, controles readback no PID exato do worker, prazos, timeouts e cenários de falha e reap testados. Os limites de fuel e memória são propagados ao runtime. `StoreLimits` e fuel tornam-se efetivos em `invoke_inner`, depois de `runtime.load` e `Module::new`. Durante decode/compile, as proteções ativas são as quotas de cgroup e o deadline absoluto do host. O teste concorrente terminou com `residuals=0`. [PR #1158](https://github.com/Personed/Praxis/pull/1158) · [CI do head](https://github.com/Personed/Praxis/actions/runs/47767544862) · [CI do main](https://github.com/Personed/Praxis/actions/runs/47768884064). **#1160 integrada em main no merge commit `e635990c` (2026-12-07)** — o head `66251f84` passou CI exact-SHA 20/20 no run [47776457710](https://github.com/Personed/Praxis/actions/runs/47776457710), com o artifact `s2-linux-enforcement-evidence` `16041021316` (`outcome=pass`, `missing=[]`), repeated-reap aprovado e 21/21 testes do adapter. A CI pós-merge exact-SHA `e635990cccd2fd94d63b310915fc5ff9f7d2b51f` também passou 20/20 no run [47777459715](https://github.com/Personed/Praxis/actions/runs/47777459715); o artifact `16041795345` registra `outcome=pass`, `missing=[]`, controles readback do PID exato e `linux_repeated_reap_never_launders_a_failed_kill ... ok`. **Antes do fechamento M1, S2 permanecia Parcial.** A admissão de plugins externos no callsite produtivo continua ausente e fail-closed antes da transferência do artefato. `request_termination` registra falhas de kill para `reap_until`, que as propaga de modo persistente entre retries; `Drop` emite diagnóstico quando seu kill best-effort falha. Novos cgroups registram PID e start-time do host e recovery valida `/proc/<pid>/stat`; nomes legacy sem start-time continuam usando apenas PID, mantendo um residual de identidade para leases antigas. `StoreLimits` e fuel tornam-se efetivos em `invoke_inner`, depois de `runtime.load` e `Module::new`; decode/compile ficam limitados pelo teto do frame do artifact, quotas cgroup e deadline do host. `execute_plugin_catalog` segue como plumbing/probe, sem ingresso desktop. Windows/macOS permanecem fail-closed sem evidência dinâmica equivalente. Desktop ingress e CSP seguem fora desta fatia. **M1/#1215 integrada em main `c4d32849` (2026-12-08)**: `docs/releasing.md` agora documenta formalmente o limite v1 — execução produtiva de plugins externos/community fora da v1, admission default-deny/fail-closed e `execute_plugin_catalog` como plumbing/validação, não ingresso suportado; README registra a limitação user-facing. CI exact-head 20/20 no run `47977657095` e exact-main 20/20 no run `47978495302`. **Validado por ensaio em `de1f3bbf` por decisão formal do usuário (2026-12-08)**: `plugin-sandbox-probe-linux` manual verde no SHA integrado, run `47987411838`, artifact `plugin-sandbox-probe-linux` `16134793467`; `classification=proof_passed`, runtime `outcome=pass`, enforcement positivo 5/5 (`fsReadEtcPasswd`/`fsWriteOutsideScope` errno 13 e `socket`/`exec`/`mount` SIGSYS 31), admission negativo antes de spawn e controles vacuous/escape rejeitados como `failed`. Caveat obrigatório transferido para M4/#1189: o gate oficial de release continua sendo dispatch manual verde no SHA exato do release candidate v1; o ensaio em `de1f3bbf` fecha M1 sem substituir esse gate futuro. |
| S3 segurança CDP/URLs/abas | SEC-03, SEC-04 | Validado | SEC-04 corrigido (#816, não reproduzido em `0176356d`). **#1146 integrada em main `0d59d972` (2026-12-07) — evidência parcial da fatia G/SEC-03 naquele momento**: adaptador reverse-RPC Rust extraído para `modus-browser-policy-rpc` e consumido pelo Tauri/harness sem alterar decisão/wire protocol; controlled-browser exact-main no run `47726138471`, job `146324748896`, com Chromium pinado `158.0.8127.107` e 2/2 testes reais sem skip — métodos críticos (`Target.createTarget`, `Network.getAllCookies`, `DOM.setFileInputFiles`, `Page.addScriptToEvaluateOnNewDocument`, `Page.setDownloadBehavior`) rejeitados antes de `debugger.sendCommand` com spy nunca chamado; navegações `file:`/`javascript:` rejeitadas; navegação loopback legítima preservada e provada por `location.href` no browser vivo; projeções de evento redatadas sem `authorization`/`cookie`/`postData`/`sessionId`/`frameId`. **Clarificação de escopo**: allowlist de métodos/domínios refere-se a domínios CDP e está coberta pelo catálogo exact-method; por D4, localhost/rede privada em navegação é permitido e não há allowlist fixa de hostnames web — política distinta de `web_fetch`. Screenshots/snapshots/eventos e leitura de página, inclusive de abas autenticadas, são classificados como leitura normal non-dangerous conforme ADR D3 e cobertura de `browser-tools`/`registry`; leitura credencial permanece separada. **#1165 integrada em main `1aa2d24c` (2026-12-07) — prova negativa não-vacuosa de canonicalização CDP**: head `076cb50a`, CI exact-SHA 20/20 no run `47834857974`; parser e Chromium pinado concordaram na canonicalização/URL efetivamente navegada, portanto nenhuma reescrita produtiva foi necessária e não há mais divergência comprovada entre valor validado e despachado. **Fechamento do escopo M1 por #1211 integrada em main `8528054a` (2026-12-08)**: `browser.control` entrou em `HIGH_RISK_ACTIONS`; em modo `auto`, `Runtime.evaluate` exige aprovação antes do dispatch e denial bloqueia antes da execução, com concessões por workspace respeitadas e métodos CDP read-only catalogados sem prompt. Exact-head 20/20 no run `47971351137` e exact-main 20/20 no run `47972084116`. Validação independente pós-merge confirmou enforcement em main (`pi-permission-extension` 22/22, E2E offline `browser_cdp`/`Runtime.evaluate` com denial e espelho Rust `modus-ui-contracts` 132/132). Para o critério M1 — `browser.control` perigoso em `auto`, `file:`/`javascript:` negadas e exact-main verde — a unidade está Validada. Checksum SHA-256 do download pinado do Chromium permanece follow-up operacional fora deste critério; #897 permanece aberta para rastreio histórico/escopo mais amplo, sem alterar o status M1 |
| S4 autorização/posse terminais | SEC-05 | Validado | Cadeia integrada em main: **#1147** (prova de ownership nos dois backends + fechamento de terminação IPC), **#1151** (`terminal:list` filtrado ao workspace do sender nos dois backends), **#1152** (isolamento de eventos no boundary window/workspace), **#1155** (CREATE vinculado à seleção main-owned da janela com overwrite de `windowLabel` e negação antes do serviço/spawn). Validação de sessão/workspace em leitura (events+list — única superfície de leitura, verificado), escrita (write/resize) e encerramento (kill/remove) com enforcement nos dois boundaries Electron/Rust antes do serviço; contrato do terminal do usuário preservado (positivos same-workspace passam nos dois lados); testes de isolamento cruzado cross/unbound/anti-laundering nos dois boundaries. Revisão adversarial independente de #1155 + auditoria completa #898 em `6050d872`. Residuais não bloqueantes documentados: enforcement Rust de internal callers sem `windowLabel` depende da cadeia upstream reverse-RPC de ownership; fallthrough de unknown-id é deliberado (terminais inexistentes/mortos) |
| S5 keychain nativo + CSP | SEC-06 | Validado | **#864 mergeado em `840e86df` (2026-12-03)**: chave no OS keychain via reverse-RPC com migração byte-compared fail-closed; **#865 mergeado em `ae9a77d6`**: CSP explícita restritiva no `tauri.conf.json`. **#1141 integrada em main `ae4a31ee` (2026-12-06) — evidência packaged exact-SHA completa nas três plataformas, run 47715626592 (workflow_dispatch no SHA mergeado), artefatos `packaged-security-probe-{linux,macos-arm64,windows-x64}-diagnostics` verificados independentemente**: cadeia de três boots passou em Linux x64, macOS arm64 e Windows x64 — plaintext legado migrado e removido byte-exato (chave aleatória por run torna passe vacuoso impossível), ciphertext pré-migração decifrado em boot keychain-only com remnant nunca presente, disagreement fail-closed com remnant preservado e mensagem explícita, CSP explícita válida com zero duplicatas/missing/mismatched em todos os boots de sucesso. Controle negativo sem secret-service falhou ruidosamente como esperado (prova de não-vacuidade do harness). Diagnóstico keychain-home-probe respondeu empiricamente a hipótese HOME↔secret-service: inherited-home e isolated-home ambos passam — o isolamento de HOME não interfere; a falha Linux original era integralmente o setup do daemon gnome-keyring no fixture CI, nunca defeito de produto. **Implementação M1 integrada em main em duas PRs (2026-12-08), naquele momento ainda sem evidência packaged final**: #1213 mergeada em `4dba182c` com exact-head 20/20 no run `47973496016` e exact-main 20/20 no run `47974134513` — probe não-destrutivo real de keychain, erro/classificação `keychain_unavailable` preservados até `safeError`, mensagem explícita de recuperação Secret Service exibida pela UI de integrações e relatório packaged passa a carregar `failureCode` sem fallback plaintext. #1214 mergeada em `301c0ecc` com exact-head 20/20 no run `47976387704` e exact-main 20/20 no run `47977450089` — `http://localhost:*`/`ws://localhost:*` removidos da CSP produtiva, `devUrl`/HMR alinhado a `127.0.0.1:5173`, contrato Rust passa a rejeitar os wildcards antigos e harness runtime positiva foi preparada para renderer/WebSocket/Doom no estado final. **Validado por evidência dinâmica em `de1f3bbf` por decisão formal do usuário (2026-12-08)**: `packaged-security-probe-linux` manual verde no SHA integrado, run `47984525216`, artifact `packaged-security-probe-linux-diagnostics` `16134033586`; renderer boot medido, WebSocket sidecar aberto sem erro/fechamento, CSP efetiva sem wildcard `localhost`, zero violações CSP, `requiredSignalsMissing=[]`, keychain-only decrypt pass e controle negativo sem Secret Service falhando fechado com mensagem acionável explícita e plaintext ausente. **v0.1.43** remove a exceção `unsafe-eval` da CSP com a retirada do jogo. Os três modos de teste exigem a política restritiva, a inicialização da interface e a conexão do WebSocket local. O backend volátil segue coberto em teste unitário. |
| S6 SSRF + limites streaming | SEC-07 | Validado | **#1111 mergeado em `13dc6311` (2026-12-06, CI 19/19 exact-SHA, revisão adversarial+coordenação)**: backpressure estrito one-chunk via async iteration (repro 7MiB/5MiB com bytes consumidos ≤ limite+1 chunk medido por contador), cancelamento do chamador propagado com liberação do stream, distinção timeout-vs-abort, erro de origem gzip propagado sem crash/hang, casos chunked/Content-Length falso/gzip bomb/exato no limite; truncamento explícito preservado; guarda SSRF/redirects sem regressão. **Re-execução diferencial em `6d19b2aa` (2026-12-06)**: guarda SSRF introduzida por `67f602e2` (#859, em main) — 61/61 `web-service.test.ts` verdes incluindo loopback `127.0.0.1`/`2130706433`/`0x7f.1`/localhost/IPv6 mapeado, private ranges, metadata `169.254`, redirect-para-privado bloqueado antes de seguir, esquemas não-http(s) rejeitados, cap de streaming 5MiB antes de materializar o restante e gzip enforcement — o fixture original de reprodução (loopback livre + materialização 7MiB) não reproduz mais (vitest, 61/61) |
| S7 REA opt-in + invalidação trust MCP | SEC-08, SEC-09 | Validado | **#1149/#1170 integradas e reconciliadas em #900 (2026-12-07)**. SEC-09/#1149 provou invalidação de trust com servidor MCP real sobre stdio, SDK oficial `tools/list_changed`, trust store SQLite file-backed e bloqueio de reconexão até re-approval após mutação de schema/metadados; SEC-08/#1170 classificou `rea.call` como ação perigosa e cobriu startup/lifecycle/ausência de execução silenciosa no escopo implementado. Ambas tiveram exact-head CI 20/20. Validação independente da sessão `d27e1a3256af4a8daa34e4230ddaf12d`: evidência SEC-08/SEC-09 válida e reproduzida em `2844c1e5` — 75/75 testes SEC-08, SEC-09 servidor real 2/2 e paridade Rust zero falhas. Exact-main verde `5313d715` no run `47941149041` (20/20); main `4c52041e` também concluiu verde no run `47943045810` (20/20). A transferência para o SHA final foi registrada explicitamente como **aceite por não-impacto do delta** — os deltas posteriores são paridade Rust strict pure/unrouted e robustez de spawn/CI, com zero interseção nas superfícies REA/MCP/aprovação; não é revalidação direta no SHA final. Issue #900 permanece aberta até revisão/fechamento pela coordenação/owner |
| S8 nomes desconhecidos subagente fail-safe | SEC-10 | Validado | #857 mergeado em `fca9810a`: explícito desconhecido falha antes de rota/dispatch/persistência, fallback `task` só por omissão — sem fallback gravável. Reexecução diferencial em main verificada independentemente: `subagent-admission-parity.test.ts` passou no exact-main run `47702902978`, job `146250780036` (log bruto conferido; suite 722 passed/4 skipped). Fixture em main: 11 casos compartilhados TS/Rust, 7 negativos adversariais (explicit-unknown, blank, typo, near-name-missing-letter, interior-whitespace, unicode-accent); decisão produtiva `subagentAdmissionDecision` rejeita explícito desconhecido com throw antes de spawn (`subagent-tools.ts`). Validação independente concluída na auditoria #898 em `6050d872` |

**P0: 8/8 validadas.**

### P1 — Confiabilidade do runtime (R1-R7)

| Unidade | Subcritérios desta matriz | Estado | Evidência/nota |
|---|---|---|---|
| R1 FailureBlacklist escopo/invalidação | FUN-01 | Validado | tree-scope mergeado (#825) e QA-04 read-only preservation validado diferencialmente; **#962 mergeada em `3481d8f3`** registra/expõe escopo de revisão na blacklist e na UI. **Validação M2 em `78866db5`:** #1222 mergeada em `da1492de` com CI exact-head 20/20 no run `48121833291`; painel Settings → Workspace inspeciona/limpa a blacklist com texto EN/PT-BR, testes renderer/navegação cobrem a superfície, `pi-sdk-runtime.test.ts` prova invalidação cross-revision natural sem apagar cache privado, e `adaptive_harness_tests.rs` cobre roundtrip IPC `list → clear → list` por strategy e `clearAll`. O push intermediário `da1492de` teve `plugin-containment · macos-latest` cancelado; o crédito final usa o exact-main integrado `78866db5` 20/20 no run `48127569431`, incluindo `verifier-first runtime regressions` verde |
| R2 IntentGate PT-BR+EN | FUN-02 | Validado | **#963 mergeada** (`c2460b5b`, `aa847207`, `4a623217`) ampliou verbos/alvos/prefixos PT-BR, conjunções bilíngues e distinção entre instrução, negação e pergunta. **Validação M2 em main `3e421263`:** #1218 mergeada em `8a6ccbd8`, preservando head `20114f52`, fecha evasões unicode/newline no scan destrutivo por NFKC+NFC, remoção de caracteres `Cf`, fold explícito de homóglifos cirílicos e newline como fronteira de cláusula; a matriz adversarial PT-BR/EN commitada cobre evasões que devem confirmar, controles de especificidade que não devem confirmar e limites documentados da camada regex. CI exact-head 20/20 no run `47991399563`; exact-main do merge `8a6ccbd8` verde no run `47992355716`; `20114f52` é ancestral de `3e421263`, cujo exact-main final também está 20/20 verde no run `47993085086`. O job `typecheck · test · biome` executa a suíte desktop nesse SHA; verificação focada complementar no checkout `3e421263` passou 232/232 em `intent-gate.test.ts`. Limites residuais documentados: quoted speech, dupla negação, base64, letter-spacing e texto reverso permanecem limites da camada regex, com a camada downstream de permissão shell como defesa em profundidade |
| R3 TaskClassifier + opt-in auto-spawn | FUN-03 | Validado | **#964 mergeada** (`33419fc9`, `5a213829`) torna auto-spawn adaptativo opt-in/default-off, aplica limiar auditável, registra confiança/custo/latência e preserva o modelo do run pai. **Validação M2 em `78866db5`:** #1224 entrou por fast-forward no head `a2a22272`, com CI exact-head 20/20 no run `48125134067`; controle positivo/negativo não-vacuoso no caminho real de `PiSdkRuntime` mostra que, com opt-in, o input complexo dispara especialista read-only e persiste `harness.route.autoSpawn` com threshold 10, EUR 11, custo deterministic-local/zero-token, latências e `childModel: "inherit"`, enquanto sem opt-in o mesmo input/fixture não chama `runSubagent` nem persiste `harness.route`. Exact-main final `78866db5` 20/20 no run `48127569431` |
| R4 reconciliação runs órfãos | FUN-11 | Validado | corrigido #817; não reproduzido em `0176356d` e preservado até `2381484` (crédito preservado conforme diretriz) |
| R5 PlanBuild/QA ordering | FUN-07, QA-07 | Validado | corrigido #814; auditoria #848 confirmou `emitHarnessQA` awaited em todos callsites em `e84dc90d`+; preservado em main (crédito preservado conforme diretriz) |
| R6 TaskState read-only evidence | FUN-10, QA-04 | Validado | corrigido #816/#813/#825; QA-04 não reproduzido desde #823/batch #825 em todas reexecuções |
| R7 RERANK-03 cold-cache/deadline | FUN-06 | Validado | **#965 mergeada** (`f0cdd9b7`) instrumenta cold/warm/cache persistente no protocolo TS/Rust e no benchmark, preservando `not-ready`, deadline e fallback sem troca de modelo. **Validação M2 em `78866db5`:** `local-models` cobre persistência de cache através de restart/bit-exact, invalidação, cold/warm e deadline medido no processo principal incluindo IPC; #1223 com head `52f038867` e merge commit `78866db5` fecha a costura end-to-end provando que `cacheState`/`cacheHits`/`cacheMisses` do worker chegam inalterados à linha de decisão `cache=warm hits=N misses=0`. O exact-head standalone `48124350826` teve `ICU collator zero-diff validation · macos-latest` cancelado apesar das demais lanes verdes; o crédito final usa o exact-main integrado `78866db5` 20/20 no run `48127569431` |

**P1: 7/7 validadas (R1, R2, R3, R4, R5, R6, R7).**

### P2 — Inteligência contextual e memória (C1-C7)

Reconciliação de nomenclatura sem alterar o total de unidades: C6/C7 passam a seguir #902 e os subcritérios corretos (`FUN-12` para `include_code`/single-flight; `FUN-09` para rules/skills). A integração CodeGraph pertinente permanece coberta dentro de C5/FUN-05, não como uma unidade adicional.

| Unidade | Subcritérios desta matriz | Estado | Evidência/nota |
|---|---|---|---|
| C1 estimativa tokens/budget | FUN-04 (bytes vs tokens) | Parcial | **#967 mergeada em `5c4e87ba`** implementa orçamento agregado produtivo no hook final `context`; **#1194 mergeada em `980c40fb`** adiciona paridade Rust strict pure/unrouted. Continua Parcial porque faltam validação independente de fidelidade/cobertura do estimador e medição real dos limites por modelo; a paridade Rust isolada não conta como comportamento produtivo |
| C2 retrieval FTS/ranking | FUN-04 (zero-hit) | Implementado sem evidência | **#973 mergeada em `5fdad3c2`** implementa consulta natural PT-BR/EN com normalização/stopwords/prefixos, ranking bm25 título/multi-termo, planner usando termos normalizados e canal de recuperação diagnosticável. Implementação presente em main; falta avaliação independente de relevância/recall, isolamento workspace e custo |
| C3 staleness/promoção memória | FUN-04, SEC-11 | Implementado sem evidência | **#976 mergeada em `ce9d15ea`** adiciona revisão/TTL, exclusão de memória expirada/fora da linhagem, renovação por verificação/promoção e bloqueio de promoção automática de propostas com instruções indiretas/metadados hostis. Implementação presente em main; falta validação independente de staleness, rollback, envenenamento/segredos e comportamento em falha Git |
| C4 injeções duplicadas | FUN-04/FUN-09 | Implementado sem evidência | **#977 mergeada em `8bfe67dc`** deduplica memória entre recuperação adaptativa e injeção automática por `excludeIds`, descontando digest já reservado do orçamento. Implementação presente em main; falta validação independente de injeção única e orçamento final em turno real |
| C5 coerência revisões ProjectModel | FUN-05 | Implementado sem evidência | **#981 mergeada** (`c37c1604`, `d246d44c`) passa escrita/eventos/leitura do Project Model a usar tree hash coerente do checkout, separado de `git.head`, excluindo `.codegraph` para não autoinvalidar edges. Implementação presente em main; falta validação independente de hit-rate/stale hits após edição, checkout e troca de branch |
| C6 include_code/single-flight fast_codebase | FUN-12 | Implementado sem evidência | **#987 mergeada em `8b396e63`** implementa `include_code` bounded real e single-flight por workspace+revisão no `fast_codebase`. Implementação presente em main; falta validação independente de conteúdo recuperado, limites, cancelamento e exact-SHA/CI da fatia |
| C7 rules/skills escopo/orçamento | FUN-09 | Implementado sem evidência | **#988 mergeada** (`5b40aa37`..`d04a6afb`) aplica globs/intelligent rules, deduplicação e orçamento UTF-8, precedência de skills e enforcement de `allowed-tools` no turno. Implementação presente em main; falta validação independente de precedência, deduplicação, orçamento e restrição efetiva de ferramentas |

**P2: 0/7 validadas — C1 Parcial; C2-C7 implementadas sem evidência e aguardando validação independente.**

### P3 — Verifier-first universal (Q1-Q5)

| Unidade | Subcritérios desta matriz | Estado | Evidência/nota |
|---|---|---|---|
| Q1 descoberta workspace/ecossistemas | QA-01 | Parcial | Descoberta npm por nome único, diretório e manifesto. Faltam outros ecossistemas e repositórios de terceiros. |
| Q2 suporte Rust/Go/Python/JS/TS | QA-02 | Validado | Linux x86_64 possui contrato documentado abaixo para Rust (`cargo`), Go (`go test -json -count=1`), Python (`pytest`/`mypy`) e JS/TS; `pytest` usa `pytest-test-summary-v1` (#1229), Go usa `go-test-json-v1` (#1230), e wrappers de download/inseguros permanecem fail-closed sem ampliação. **Validação M3 em `e4333b21`:** #1229 teve exact-head 20/20 no run `48148088221`; #1230 teve exact-head 20/20 no run `48152200243` e exact-main 20/20 no run `48154584144` |
| Q3 Windows/plataformas | QA-02 (npm terminal Windows) | Não iniciado | reproduzido; probes Windows pendentes |
| Q4 args/config/escopo + read-only preservation + zero-test | QA-03, QA-04, QA-05 | Validado | QA-03 corrigido #828/#830 (não reproduzido `66c554a`); QA-04 #825; QA-05 #832 com bordas ANSI/skipped-only/absent + metadata fail-closed obrigatória #852/#854 — todos subcritérios com evidência diferencial em main |
| Q5 alinhamento bash/terminal_run + propagação evidência + revisão vinculada | QA-06 | Validado | output metadata end-to-end e binding workspace revision existem (#837/#852/#854); **#1227 mergeada em `ef074f33`** tornou `terminal_run` parte de `CORE_TOOL_NAMES` no filtro TS e no espelho Rust, mantendo `bash` sem ampliação insegura. O teste cold/warm prova que uma seleção vazia do ranker não esconde `terminal_run` enquanto uma ferramenta não-core de controle permanece omitida; CI exact-head 20/20 no run `48135369571` e exact-main integrado `e4333b21` 20/20 no run `48154584144` |

**P3 tem 3/5 unidades validadas (Q2, Q4 e Q5), uma parcial (Q1) e uma não iniciada (Q3).**

#### Contrato Linux x86_64 de checks por linguagem (Q2)

O suporte certificado em Linux x86_64 é intencionalmente conservador. Ele exige que a toolchain da linguagem já esteja instalada no projeto/ambiente do usuário e não adiciona wrappers novos ao modelo de ameaça.

- **Rust**: `cargo test`, `cargo check`, `cargo clippy` e `cargo build` diretos, com cobertura full-project somente em invocações workspace-wide reconhecidas; evidência de teste usa `cargo-test-summary-v1`.
- **Go**: somente `go test` direto com `-json` e `-count=1` (ou `-count 1`), porque output plain não é evidência estrutural suficiente e JSON cacheado pode repetir eventos sem reexecutar testes. `./...` é full-project; padrões locais recursivos `./pkg/...` são escopados, enquanto pacotes exatos `./pkg` não certificam cobertura porque o escopo de diretório não pode distinguir subpacotes. Flags adicionais, padrões de import não locais e invocações sem um dos dois requisitos não certificam. `go-test-json-v1` exige linhas JSON íntegras, fechamento dos pacotes e terminal `pass`/`fail`/`skip` para cada teste iniciado.
- **Python**: `pytest` direto somente com argumentos posicionais seguros; `pytest .` é full-project, caminhos concretos são escopados e `pytest` bare não prova cobertura full-project. Flags, nodeids, `python -m pytest` e runners como `uv` não certificam. `pytest-test-summary-v1` marca skipped-only, zero testes, ausência de sumário final e capturas incompletas como indisponíveis. `mypy` direto permanece o tipo check Python reconhecido em escopo explícito.
- **JS/TS**: executáveis locais diretos `vitest`, `jest`, `mocha`, `tsc`, `eslint`, `biome` e `vite`; `pnpm exec` e `yarn exec --` somente quando resolvem diretamente um desses executáveis locais. Scripts npm controlados pelo contrato de ownership/policy existente também certificam quando seu corpo é uma invocação já reconhecida neste contrato.
- **Fail-closed residual**: `npx`, `bunx`/executores com download, composição shell, expansões, wrappers de linguagem não pinados e formulários fora da lista acima não são ampliados nem contam como evidência.

### P4 — Gestão de contexto (X1-X4)

| Unidade | Subcritérios desta matriz | Estado | Evidência/nota |
|---|---|---|---|
| X1 compactação Pi SDK preservando evidências | HAR-01 | Implementado sem evidência | **#1153 mergeada em `b4c31bef`** conecta preservação estruturada ao hook real `session_before_compact`, delegando primeiro ao resumo nativo Pi e anexando objetivo, critérios, revisões, decisões, falhas, evidências e spill recuperável; testes da PR afirmam caminho real `compact()` multi-turn com restart file-backed. Implementação presente em main; falta revalidação independente final dos bloqueios originais e evidência E2E em sessão longa |
| X2 pruning estrutural/KV cache | HAR-02, HAR-05 | Parcial | exact duplicate pruning implementado; **#1196 mergeada em `4c52041e`** adiciona paridade Rust strict pure/unrouted do compaction pruner, sem callsite produtivo nem alteração de comportamento. Relatório/medição de KV cache hit antes/depois, inclusive Build↔Plan, continua pendente |
| X3 spill sem recursão/quotas/tombstones | HAR-03 | Parcial | hardening #825 mergeado; cross-session/quotas parciais validadas em revisão |
| X4 repeat guards ciclos reais | HAR-04 | Parcial | Com a proteção opcional, os testes cobrem repetições simples, alternadas e ciclos de três e quatro passos. Há controle com a proteção desligada. Falta medir falsos positivos e produtividade em sessões reais prolongadas. Ver [recuperação do harness](harness-goal-recovery.md). |

**P4: 0/4 validadas — X1 implementada sem evidência; X2-X4 Parciais.**

### P5 — Subagentes (A1-A3)

| Unidade | Subcritérios desta matriz | Estado | Evidência/nota |
|---|---|---|---|
| A1 slots/cancelamento/worktree isolamento | FUN-08 | Parcial | Sete admissões simultâneas com Git real, limite de seis e reutilização de vaga em `pi-sdk-runtime.test.ts`. Falta a prova no pacote. |
| A2 cleanup pós-falha + proibição commit após erro | FUN-08, EVAL-05 | Parcial | Falha e cancelamento preservam o checkout. `subagent_worktrees_tests.rs` cobre recusa de integração e descarte explícito. Falta validar a ação pela janela do aplicativo instalado. |
| A3 resultados completos + espera orientada a eventos | FUN-08, PERF-02 | Parcial | Espera com notificação, reconciliação a cada dois segundos e leitura por execução. A retomada foi exercitada com provedor simulado. |

**P5: 0/3 validadas.**

### P6 — Performance e arquitetura (P1, P2, M1, M2)

| Unidade | Subcritérios desta matriz | Estado | Evidência/nota |
|---|---|---|---|
| P1 consultas/índices EventStore | PERF-01, PERF-02 | Parcial | generated indexes benchmark 34-45× controlado (#833/#843/#845/#847/#850); anti-joins/multi-session auditados e descartados por falta de ganho real — decisão documentada #848; polling residual |
| P2 hashing async seguro | PERF-03 | Bloqueado | auditoria #848: cache/stat validation enfraqueceria anti-stale/TOCTOU; redesign async desproporcional — descartado por ora, não implementável sem redesign |
| M1 decomposição PiSdkRuntime | PERF-04 | Parcial | `BackgroundChildTasks` passou a controlar reservas e notificações. A coordenação e a persistência continuam em `PiSdkRuntime`. |
| M2 pipeline único/ownership Rust produtivo | ARCH-01..07 | Parcial | overlap schema TS/Rust convergente idempotente (auditado #838); shadow inventory alto; diretriz suspende novos shadows |

**P6: 0/4 validadas.**

### P7 — CI e avaliação (E1, E2)

| Unidade | Subcritérios desta matriz | Estado | Evidência/nota |
|---|---|---|---|
| E1 testes crates produtivos/plataformas | CI-01, CI-02, CI-05 | Parcial | CI proposta acrescenta testes de nove crates à compilação e aos testes do app. Falta verificar a nova distribuição instalada e as demais plataformas. |
| E2 baseline inferência real + corpus | EVAL-01..12 | Parcial | harness+corpus v1/v2 implementados (9 tarefas), baseline nunca executado; inferência credential-free local provada em CI nos runs `48335428551`/`48353197252`; dimensão Praxis-side executável sem credencial e apenas não executada; bloqueio residual restrito ao braço Codex/frontier de EVAL-08/09 |

**P7: 0/2 validadas.**

### Resumo da contagem na candidata de 18/12/2026

Na candidata de 18/12, A2, Q1 e M1 passam a parciais. A pontuação validada permanece em 18. Os testes de memória reproduzem vencimento e revisão desconhecida em `project-memory-service.test.ts`. C2 e C3 ainda precisam de validação independente do conjunto de critérios em sessões longas.

| Estado | Unidades | Total |
|---|---|---|
| Validado | S1, S2, S3, S4, S5, S6, S7, S8, R1, R2, R3, R4, R5, R6, R7, Q2, Q4, Q5 | **18/40** |
| Parcial | C1, Q1, X2, X3, X4, A1, A2, A3, P1, M1, M2, E1, E2 | 13/40 |
| Não iniciado | Q3 | 1/40 |
| Bloqueado | P2 | 1/40 |
| Implementado sem evidência | C2, C3, C4, C5, C6, C7, X1 | 7/40 |
| Regressão | — | 0/40 |

Nota de honestidade metodológica: a contagem foi recalculada a partir dos estados das 40 linhas após a reconciliação M1 até `de1f3bbf`, o baseline M2 em `3e421263`, o fechamento de evidência M2 em `78866db5` e a correção factual E2 de 2026-12-12. Cada "Validado" possui SHA e evidência vinculada; S3 conta como Validado apenas no escopo de aceite M1 registrado na própria linha. S5 foi validado pela prova dinâmica packaged manual em `de1f3bbf`; S2 foi validado por ensaio manual em `de1f3bbf`, com o gate oficial no SHA do release candidate transferido explicitamente para M4/#1189. `Implementado sem evidência` registra código mergeado que ainda não recebeu validação independente e **não** conta como conclusão. E2 não está mais bloqueado de forma universal por credencial: a dimensão Praxis-side é executável sem credencial, mas ainda não foi executada como baseline; o bloqueio residual é o braço Codex/frontier de EVAL-08/09 — nenhuma evidência será fabricada.
