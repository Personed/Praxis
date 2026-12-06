# REV-007 — avaliação e contrato estrutural do ledger

Data: 2026-12-05. Fonte normativa: issue [#927](https://github.com/Personed/Praxis/issues/927), épico [#921](https://github.com/Personed/Praxis/issues/921) e contratos REV-001 em `docs/super-reviewer/review-contracts.md`.

## Limite anti-fabricação

Esta fatia entrega somente inventário, reconciliação contratual e validador estrutural executável. Ela **não** implementa o ledger de produção, migração SQLite, integração de runtime, crash injection, prova real de revisão, verificação ponta a ponta nem homologação. O status da máquina de estados continua `contract_only_not_implemented`; zero itens são `verified` ou `homologated` por esta entrega.

Contrato ≠ prova. Um documento válido para o validador demonstra apenas que o formato estrutural respeita as invariantes declaradas; não demonstra que o Praxis executou, persistiu ou recuperou uma revisão real.

## Inventário do que já existe

| Área existente | Observação em main | Consequência para REV-007 |
| --- | --- | --- |
| `agent_runs` / `agent-run-store.ts` | Persiste identidade de execução do agente com `status` restrito a `running`, `completed`, `failed`, `blocked`, `cancelled`. | Serve como referência de proveniência (`originAgentRunId`); não deve ser alargado para estado de snapshot/container/teste/mídia. |
| `agent_events` / `agent-event-store.ts` | Store append-only de payloads JSON com `rowid` como cursor e páginas keyset. | É referência de proveniência e padrão de paginação, mas não é um journal normalizado integral de comandos/testes/tentativas. |
| Projeção QA / `qa-evidence.ts` | Resume evidências compactas e classifica zero-testes/skipped como indisponíveis. | É uma projeção limitada; não pode truncar nem substituir o relatório integral. |
| Contratos REV-001 | Já separam execução, parecer, cobertura, testes e evidência. | REV-007 precisa adicionar journal durável e proveniência por tentativa sem conflitar essas dimensões. |
| Runtime de produção | Não existem tabelas `review_runs`, `review_attempts`, `review_commands`, `review_tests`, `review_findings`, `review_artifacts` ou `review_patches`. | Implementação e migrações ficam fora desta fatia. |

## Reconciliação com a issue #927

A issue pede transições desde admissão por `queued`, `snapshotting`, `preparing`, `running` e `collecting`, além de estados terminais. O contrato REV-001 anterior usava `queued`, `preparing`, `running`, `blocked`, `cancelling`, `cancelled`, `completed`, `failed`; a diferença é resolvida na versão estrutural de REV-007 acrescentando `snapshotting` e `collecting` sem redefinir `AgentRunStatus`. A máquina de estados estrutural está em `rev007-ledger-contract.json` e rejeita transições fora da lista.

As dimensões continuam independentes:

- `executionStatus`: ciclo de vida operacional, nunca implica aceite;
- `reviewVerdict`: parecer da revisão;
- `coverageStatus`: cobertura do plano/escopo;
- `testVerdict`: resultado agregado de testes;
- `evidenceStatus`: completude das evidências;
- `patchStatus`: trilha separada de correção.

Invariantes contratuais principais:

1. Intenção de comando é registrada antes do dispatch; resultado observado só existe após settlement.
2. Intenção interrompida sem settlement permanece `uncertain` e não é reexecutada automaticamente.
3. Retry usa `attemptId` próprio e preserva tentativa anterior.
4. Reuso de `commandId` com origem, argumentos, diretório ou escopo diferente é rejeitado.
5. Acesso cruzado de sessão/run é negado fail-closed.
6. Falha de infraestrutura, falha de produto, hipótese e evidência incompleta permanecem distintos.
7. Zero teste ou somente testes ignorados nunca vira `passed`.
8. Paginação/exportação integral precisa enumerar comandos, testes, tentativas e artefatos exatamente uma vez; projeção compacta truncada precisa declarar truncamento.
9. Findings carregam versão/fonte, localização, comportamento esperado/observado, condição, impacto, grau de confiança, atribuição de introdução e referências de reprodução/evidência.

Durabilidade e proveniência ficam declaradas separadamente no contrato: o journal é append-only, intenção de comando comete antes do dispatch, dispatch/resultado são observações separadas, retry preserva a tentativa anterior, e toda linha de execução resolve `runId` + `attemptId` antes de ser aceita. Compacção pode indexar ou projetar, mas nunca apaga a verdade integral do ledger.

## Cobertura estrutural nesta fatia

| Pedido da #927 | Estado nesta fatia |
| --- | --- |
| Schema/contratos de runs, findings, attempts, tests, commands, artifacts e patches | Declarado em `rev007-ledger-contract.json`; produção ausente. |
| Lifecycle `queued/snapshotting/preparing/running/collecting` + terminais | Declarado e validado estruturalmente, incluindo rejeição de transição inválida/pós-terminal. |
| Separação de execução, parecer, cobertura, testes e evidência | Declarada e exercida por fixture de cobertura parcial com achado bloqueador. |
| Intenção antes de dispatch, resultado depois de settlement | Invariante executável no validador. |
| Preservar retry/attempt com identidade própria | Fixture válida e testes de identidade/sequência. |
| Findings com versão, localização, esperado/observado, condição, impacto, prova e atribuição | Campos obrigatórios e referências cruzadas validadas. |
| Referenciar sessões/runs existentes sem conflar `AgentRunStatus` | Reconciliado no inventário; teste impede alargamento do union type existente. |
| Rejeitar IDs reutilizados com origem/argumentos diferentes e acesso cross-session | Implementado no validador estrutural e coberto por testes. |
| Intenção incerta interrompida não reexecutada automaticamente | Implementado no validador estrutural e coberto por testes. |
| Zero testes/skipped-only não contam como passagem; infraestrutura não vira defeito de produto | Implementado no validador estrutural e coberto por testes. |
| Paginação/exportação integral | Apenas requisito contratual; sem banco ou paginação real nesta fatia. |
| Migrações preservando sessões/runs existentes | Não implementado; exige fatia de produção. |
| Crash injection entre intenção/dispatch/resultado | Não executado; exige implementação real e teste de falha. |
| Homologação/verificação real | Não executada; zero itens verificados ou homologados. |

## Artefatos desta fatia

- `rev007-ledger-contract.json`: contrato canônico estrutural, entidades, lifecycle, identidade, integridade e fixtures válidos estruturalmente.
- `apps/desktop/scripts/validate-rev007-ledger-contract.mjs`: validador estrutural executável.
- `apps/desktop/scripts/validate-rev007-ledger-contract.test.mjs`: testes do validador, incluindo falhas obrigatórias para transição inválida, reuso incompatível de identidade, escopo cruzado, replay de resultado incerto, contabilidade de testes e confirmação sem reprodução.

## Lacunas que permanecem abertas

Nenhum critério de aceite de produção da issue #927 é declarado satisfeito. Permanecem para fatias posteriores: schema/migrações reais, ownership/writer do runtime, integração com sessões e runs existentes, testes de isolamento, paginação real contra banco, crash injection entre intenção/dispatch/resultado, cenários de retry/zero-test/skipped-only em execução real e prova adversarial end-to-end.

## Implementação do ciclo de vida no sidecar

O `ReviewLedgerStore` grava a admissão e o primeiro evento na mesma transação SQLite. A admissão verifica se sessão, run, mensagem e workspace pertencem à mesma origem. O ledger mantém as referências de origem após rollback do run de agente. A exclusão explícita da sessão original remove seus registros em cascata.

Os IDs de contexto e de snapshot começam vazios e são fixados juntos na transição `snapshot_persisted`. A transição `environment_ready` vincula uma sessão filha do mesmo workspace e da mesma sessão de origem. Uma retomada usa a filha já vinculada. O histórico registra bloqueios com código de causa e distingue pedido de cancelamento de confirmação.

Cada transição exige a sequência esperada e um ID de operação. Repetir a mesma operação retorna o evento gravado. A leitura paginada fixa a sequência máxima ao abrir a primeira página, de modo que eventos novos ficam disponíveis na próxima consulta. Os testes usam SQLite em disco, reabertura e falhas injetadas durante a escrita.

## Journal de tentativas e comandos

O `ReviewExecutionStore` usa o mesmo banco do sidecar e valida run, origem, snapshot e sessão filha em cada leitura e gravação. Cada nova tentativa recebe uma sequência e pode apontar para a tentativa que motivou o retry. A paginação conserva os registros anteriores e fixa a última sequência incluída na primeira página.

A intenção grava o SHA-256 dos bytes dos argumentos e o hash da identidade do comando. Antes de despachar, o consumidor precisa obter uma reserva que só é concedida uma vez para essa identidade. A observação do despacho e a gravação do resultado são eventos separados. Se houver reserva sem resultado, a consulta retorna `uncertain` e outra tentativa de reserva é recusada. A intenção sem reserva fica `pending` e aparece no histórico mesmo depois de uma interrupção.

Os testes usam SQLite em disco, conexões distintas, um processo descartável que termina após gravar um efeito de teste e falhas de gravação injetadas. O registro de um resultado de comando fica separado do veredicto agregado de testes.

## Observações de testes e referências de artefatos

O `ReviewExecutionStore` registra cada observação de teste com ID próprio e vincula a tentativa ao comando no banco. Resultados `passed` e `failed` exigem despacho observado. Planejamento, descoberta, interrupção e falha de infraestrutura são observações explícitas. Um retry acrescenta fatos ao histórico da revisão e preserva a falha anterior.

A importação de um artefato completo ou parcial fornece tamanho, SHA-256 e chave de armazenamento ao ledger. O teste só pode referenciar artefatos da mesma tentativa. O banco guarda esses metadados e o importador é responsável pelos bytes. IDs repetidos retornam o registro original quando o conteúdo coincide. Cada consulta paginada fixa sua sequência final e valida origem, snapshot e sessão filha.

Fixtures SQLite em disco exercitam migração, reabertura, paginação com novas gravações, referência a evidência parcial e isolamento entre sessões e tentativas.

## Achados e atribuição à mudança

O coletor pode gravar um achado com localização no snapshot, impacto, condição, comportamentos esperado e observado e referências às evidências da revisão. Para registrar um achado como confirmado, o ledger exige um teste de reprodução falho no snapshot revisado. Uma observação de infraestrutura pode acompanhar uma hipótese.

A atribuição à mudança usa testes do mesmo cenário, framework e critério. Um teste que passa em um snapshot de baseline distinto e falha no snapshot revisado sustenta atribuição positiva. Uma falha com o mesmo resultado no baseline sustenta a atribuição de defeito preexistente. Atribuição sem uma comparação suficiente fica `unknown`.

Os testes verificam a reabertura do banco com achados persistidos, retenção de mais de 500 registros de teste e de 21 referências de artefato e leitura de observações anteriores aos campos de baseline.

## Despacho, avaliação e referências de patch

O `dispatchCommand` grava intenção e reserva em SQLite antes de chamar o dispatcher. O dispatcher registra a observação de início quando o ambiente aceita o comando. Se houver desconexão depois da reserva, a consulta mantém `uncertain` e o journal conserva a reserva original.

O coletor grava revisões de parecer, cobertura, testes e evidência em transação com a projeção atual do `ReviewRun`. A API valida os fatos disponíveis para cada dimensão. Testes vazios ou apenas ignorados ficam sem veredicto aprovado. Evidência parcial pode coexistir com um teste aprovado, e cobertura parcial pode coexistir com um achado confirmado. O lifecycle da revisão e o status do run de agente continuam independentes desse registro.

A projeção compacta declara `projectionTruncated` quando alguma categoria excede o limite. Os leitores paginados enumeram o histórico integral. O journal do patch vincula proposta, achado, snapshot de base, resultado testado e hash das precondições. Um resultado aplicado com bytes diferentes do snapshot testado traz `requiresRevalidation` e preserva as duas identidades.

Fixtures em SQLite persistido cobrem esses contratos, inclusive falha na gravação do parecer e desconexão após despacho. O roteamento do agente e dos comandos usa os componentes do ledger nas entregas [REV-006](https://github.com/Personed/Praxis/issues/931) e [REV-008](https://github.com/Personed/Praxis/issues/932). O importador de bytes e a aplicação no editor pertencem à [REV-009](https://github.com/Personed/Praxis/issues/928) e à [REV-013](https://github.com/Personed/Praxis/issues/936).
