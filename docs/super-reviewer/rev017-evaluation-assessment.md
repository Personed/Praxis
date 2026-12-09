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
