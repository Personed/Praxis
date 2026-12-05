# Avaliação REV-010 — fatos do runner no QA sem perda de proveniência ou cobertura

Data: 2026-12-05. Fonte normativa: issue [#933](https://github.com/Personed/Praxis/issues/933), épico [#921](https://github.com/Personed/Praxis/issues/921) e contratos REV-008/REV-009.

## Escopo desta fatia

Esta fatia entrega somente inventário, reconciliação contratual e validador estrutural executável para um adapter tipado de execução Kiri no QA do Harness. Ela **não** implementa adapter, parser/projeção, integração com `qa-evidence`, event store, ledger, paginação/exportação nem integração real de runner/artefatos. O status permanece `contract_only_not_implemented`; zero itens são `verified` ou `homologated`.

Contrato ≠ prova. O validador rejeita violações estruturais, mas não processa eventos reais, não confere workspace bytes, não valida mídia, não integra Harness e não executa runner Kiri. Homologação futura exige fixtures extensas e integração real REV-008/009 com aprovado, reprovado e falha de mídia.

## Reconciliação de dependências

| Dependência | Composição em REV-010 |
| --- | --- |
| REV-008 | Produz fatos de execução: run/tentativa/comando/snapshot/resultado, tentativas completas e distinção entre asserção, infraestrutura, timeout e não executado. |
| REV-009 | Produz referências duráveis de artefatos/mídia. REV-010 separa completude de evidência do veredito de teste sem redefinir digest/persistência. |

## Inventário funcional exigido

A issue pede adapter tipado de execução Kiri para QA, preservando invariantes e distinguindo execução, veredito, evidências e validade no workspace atual. O contrato estrutural cobre:

1. contrato autenticado/versionado de fatos com validação de run/sessão/tentativa/comando/snapshot/resultado completo;
2. mapeamento para QA sem rótulos falsos de bash/terminal_run e somente execuções iniciadas/encerradas pelo executor elegível;
3. distinção entre passed, failed, skipped, flaky, timed_out, blocked/not_run e confirmação do usuário; zero testes não satisfaz validação;
4. separação entre completude de mídia e veredito; vídeo obrigatório ausente impede entrega plena sem transformar teste aprovado em falha de asserção;
5. referência à versão testada e invalidação para workspace atual quando bytes divergirem;
6. projeção compacta ao Harness sem truncar ledger integral, contagens, eventos ou referências;
7. detecção de alterações de teste/baseline que tentem aparentar correção sem preservar critério.

## Invariantes estruturais

O contrato está em [`rev010-qa-adapter-contract.json`](rev010-qa-adapter-contract.json) e o validador em `apps/desktop/scripts/validate-rev010-qa-adapter-contract.mjs`. Invariantes principais:

- fatos têm versão/autenticação/ids compatíveis; IDs incompatíveis ou executor inelegível são rejeitados, nunca reinterpretados;
- texto do modelo não é execução e rótulo `bash`/`terminal_run` não é aceito para fatos Kiri;
- zero testes, skipped-only, retry instável e evento incompatível não fabricam aprovação;
- evidência obrigatória incompleta impede aceitação plena mas não reclassifica o teste como falha de asserção;
- passing histórico não se transfere para bytes novos; workspace divergente mantém resultado legível como histórico inválido para o atual;
- projeção compacta preserva totais integrais e aponta paginação/exportação do ledger;
- alteração/apagamento de assertiva, teste ignorado ou baseline visual mutado fica visível e não prova correção;
- obrigação de check e autorização de ferramenta permanecem contratos distintos.

## Verificação futura necessária

A implementação real precisa estender testes QA com fontes mutáveis, IDs incompatíveis, eventos repetidos e todas as classificações; integração real REV-008/009 com resultado aprovado, reprovado e falha de mídia; e invariantes de sessão/workspaceRevision sem ampliar contexto indiscriminadamente. Mocks ou este contrato não contam como homologação.
