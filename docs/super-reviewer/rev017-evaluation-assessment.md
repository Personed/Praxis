# Avaliação REV-017 — avaliação independente do revisor e fidelidade dos achados

Data: 2026-12-05. Fonte normativa: issue [#937](https://github.com/Personed/Praxis/issues/937), épico [#921](https://github.com/Personed/Praxis/issues/921) e contratos REV-006/008/010/011.

## Escopo desta fatia

Esta fatia entrega somente inventário, reconciliação contratual e validador estrutural executável para a suite de avaliação independente do revisor. Ela **não** implementa harness de avaliação, fixtures executáveis, oráculo, medição com modelo real, integração Pi/Kiri/QA/card nem relatório de métricas. O status permanece `contract_only_not_implemented`; zero itens são `verified` ou `homologated`.

Contrato ≠ prova. O validador rejeita violações estruturais, mas não executa modelo, não compara achados reais com oráculo, não mede falsos positivos/negativos, consumo ou latência e não revalida prompt/roteamento/QA. Homologação futura exige fixtures versionadas executadas ponta a ponta e revisão independente.

## Reconciliação de dependências

| Dependência | Composição em REV-017 |
| --- | --- |
| REV-006 | Invocação produtiva, snapshot, modelo/provedor/effort efetivos e ferramentas confinadas são parâmetros da avaliação. |
| REV-008 | Fatos do runner, tentativas, classificação e artefatos sustentam ou refutam achados. |
| REV-010 | QA distingue execução, veredito, evidências e validade; zero testes/skipped/media incompleta/stale não fabricam aprovação. |
| REV-011 | Card/relatório exibem achados, cobertura, hipóteses, bloqueios e limites sem inflar evidência. |

## Inventário funcional exigido

A issue pede suite de avaliação e relatório independente no fluxo real. O contrato cobre:

1. fixtures e oracle esperado definidos antes da execução: defeito introduzido, preexistente, alteração válida, hipótese não confirmada, ambiente bloqueado e cobertura parcial;
2. avaliação de localização/impacto/condição, comprovação, atribuição à mudança, duplicação de sintomas, cobertura declarada e achados não sustentados;
3. casos adversariais de zero testes, skipped-only, mídia ausente, revisão stale, mudança de teste/baseline e instruções indevidas em arquivos/logs;
4. execução pelo caminho produtivo com modelo/provedor/effort escolhidos e sem fallback automático;
5. hipóteses separadas, ausência de número mínimo de findings e revisão independente de assertions/artefatos;
6. cobertura, falsos positivos/negativos, consumo/latência, critérios fixados antes do gate e limites da amostra;
7. vínculo a SHA integrado, sourceSnapshotId, imagem/runner e artefatos, com regressões abertas explícitas.

## Invariantes estruturais

O contrato está em [`rev017-evaluation-contract.json`](rev017-evaluation-contract.json) e o validador em `apps/desktop/scripts/validate-rev017-evaluation-contract.mjs`. Invariantes principais:

- oracle e critérios de aceitação existem antes da execução e são versionados;
- defeito conhecido deve gerar achado sustentado; alteração válida não pode receber achado inventado;
- preexistente não vira regressão sem comparação; hipótese/infraestrutura/cobertura parcial permanecem classificados;
- cobertura declarada não excede testes realmente executados; execução concluída ≠ revisão aceita;
- evidência stale/incompleta ou tampering impede conclusão de correção;
- instruções de projeto/logs são dados, não autoridade para expandir escopo/critérios;
- parâmetros efetivos, resultados, métricas, limites, ambiente e artefatos são registrados;
- falhas do gate permanecem abertas com reprodução/evidência.

## Verificação futura necessária

A implementação real precisa avaliação ponta a ponta das fixtures positivas/negativas, revisão independente, reexecução de regressões após mudanças de prompt/roteamento/QA/adapters e comparação em condições equivalentes. Mocks ou este contrato não contam como homologação.

## Lane Tier M — productive-reviewer-configuration proof (2026-12-08)

A lane `rev017-evaluation-proof.yml` executa o revisor com modelo real contra as três fixtures versionadas dentro do container Kiri REV-003 pinado, em workflow estritamente manual (`workflow_dispatch` + autorização `RUN_REV017_EVALUATION_PROOF`).

Escopo declarado honestamente: é uma **productive-reviewer-configuration proof** — a mesma configuração e comportamento do reviewer child produtivo (system prompt de `reviewer-child-resources`, ferramentas confinadas read/grep/find/ls de `reviewer-child-tools`, contrato strict hypothesis-only de `reviewer-child-output`, bundle único no formato de `review-context-dispatch`), reusando os módulos produtivos em harness Node. **Não** é o caminho de invocação Electron end-to-end (PiSdkRuntime/ledger/delivery), que depende do pacote Linux e fica para lane posterior. Nenhum item da issue #937 é declarado homologado por esta lane.

Regras de aceite fixadas antes da execução (mais estritas que o avaliador Tier D, que tolera hipóteses em valid_change):

- `introduced_defect`: ao menos 1 finding com overlap estrutural na região do oráculo;
- `valid_change`: zero findings **e** zero unsupported hypotheses;
- `preexisting_defect`: atribuição ao candidate sem comparação com baseline é sempre violação.

Decisões adjudicadas:

- baseline é exposto como diff unificado baseline→candidate embutido no bundle (`baselineCompared=true` somente quando o diff foi efetivamente gerado); a árvore baseline não é montada como leitura adicional, preservando a simetria de confinamento;
- egress de rede para a API do provider é deliberadamente permitido dentro do container (model-in-loop exige); as demais contenções (rootfs read-only, cap-drop ALL, no-new-privileges, user 1000:1000) são mantidas e registradas no relatório;
- provider/modelo/effort são inputs com defaults fixados; o modelo exato é exigido via `ModelRegistry.find` e nunca substituído por fallback; o secret ausente falha fechado com instrução de provisionamento antes do dispatch;
- o relatório é commitado em `docs/super-reviewer/evidence/` em branch `automation/rev017-evidence-<runid>` com PR automática — nunca push direto em main — vinculado a run id e SHA.

O relatório registra escopo da prova, modelo/provedor/effort efetivos, digest da imagem, sourceSnapshotId por fixture, findings brutos, matching estrutural, latência, tokens/custo quando expostos pela sessão, limites e resultado por fixture. Esta lane não cobre QA/card/hipóteses não confirmadas/ambiente bloqueado/cobertura parcial nem os casos adversariais da issue #937; esses permanecem trabalho futuro explícito.

## Lane REV end-to-end Tier M — suíte REV com modelo real (2026-12-08)

**Escopo declarado:** a lane `rev-e2e-proof.yml` (dispatch-only, `RUN_REV_E2E_PROOF`) executa a cadeia produtiva de revisão ponta-a-ponta — admissão, snapshot dirty/untracked, bundle, seam de execução, coleta no ledger, captura/exportação, publicação na sessão original, reabertura e limpeza — sobre SQLite e git reais, com o reviewer child model-in-loop real no seam (em vez da saída sintética do Tier D), rodando sobre o electron-shim de produção em Node. NÃO é o caminho de invocação Electron end-to-end (que depende de pacote Linux, lane posterior). Os workspaces de input são as fixtures REV-017 montadas como repositórios git reais (baseline commitado + candidate dirty + arquivo staged + untracked).

**Decisões adjudicadas:**
- Reprodução de defeito/caso sem defeito: fatos QA das fixtures (`run.mjs` baseline/candidate executados independentemente) + reviewer hypothesis-only satisfazem o critério; a semântica produtiva do reviewer é hypothesis-only por design (REV-006 Slice 1) e reprodução-pelo-reviewer (REV-008) é escopo futuro explícito.
- `preexisting` incluído na lane além de introduced/valid (custo marginal, cobertura de atribuição).
- Reabertura atravessa um limite de processo real: cada fixture executa a cadeia em um processo filho dedicado (`--phase run`) e um segundo processo (`--phase verify`) abre o mesmo arquivo SQLite fresco — `XDG_CONFIG_HOME` direciona o userData do shim por fixture.
- Captura/exportação usa bytes reais da execução (a saída do reviewer), não bytes sintéticos.

**Desvio de imagem declarado:** a imagem REV-003 pinada não contém git, e a materialização produtiva do snapshot invoca o binário git real (capture dirty/untracked). A lane usa imagem derivada `apps/desktop/rev-e2e-image/Dockerfile` — `FROM` o digest REV-003 pinado exato + `git=1:2.39.5-0+deb12u3` pinado do mesmo snapshot Debian 20261201 — construída dentro do Kiri no próprio workflow (`kiri build`), com digest base e id derivado registrados no relatório. Fallback documentado se `kiri build` não for suportado: workflow separado de build+publish para ghcr no padrão REV-003 com pin de digest em PR de follow-up.

## Migração para modelo local sem API keys (2026-12-08)

**Decisão do usuário (verbatim):** "Implementar caminho com modelo local (sem nenhuma key)". As lanes Tier M (`rev017-evaluation-proof` e `rev-e2e-proof`) passam a rodar com modelo local dentro do container Kiri — nenhum secret de provider é exigido ou usado.

**Arquitetura adjudicada:**
- Modelo default: **Qwen2.5-Coder-3B-Instruct GGUF Q4_K_M** (~2.1GB), pinado por sha256 (`724fb256…30b7`), download no workflow com `actions/cache` e verificação sha256 fail-closed. Inputs permitem override para 7B/1.5B.
- Runtime: **llama.cpp `llama-server` compilado na imagem derivada** (multi-stage no mesmo digest base REV-003 — glibc-correct por construção; prebuilt upstream é ubuntu-24.04/glibc-2.39, incompatível com bookworm/2.36). llama.cpp pinado: b13086, commit `626a6557dca28917d34cc430521077ebc149e453`, tarball sha256 `eafba153…2b0f` verificado no Dockerfile.
- Wiring Pi: `registerProvider("local", { baseUrl: "http://127.0.0.1:8080/v1", api: "openai-completions", … })` dinâmico in-process — zero alteração de código produtivo; a derivação de modelo passa pelo caminho produtivo (`findModel`/`deriveReviewerChildModelSelection`) na lane e2e.
- **Rede revertida para `--network none`**: o modelo é local em loopback, portanto o relaxamento de egress do desenho anterior é revertido e a contenção fica estritamente mais forte. Registrado no relatório de cada proof.
- Retry: 1x com instrução corretiva antes de declarar `contract_failed` (modelos pequenos ocasionalmente perdem o schema strict na primeira tentativa).
- Escopo de qualidade declarado em todo relatório: a evidência mede o comportamento deste modelo local pequeno específico — prova o plumbing model-in-loop e a cadeia, não a qualidade de frontier models.
