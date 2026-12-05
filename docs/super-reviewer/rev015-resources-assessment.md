# Avaliação REV-015 — quotas, cancelamento, evidências e limpeza controlada

Data: 2026-12-05. Fonte normativa: issue [#930](https://github.com/Personed/Praxis/issues/930), épico [#921](https://github.com/Personed/Praxis/issues/921), contratos REV-004/REV-007/REV-009/REV-012 e matriz de aceite.

## Escopo desta fatia

Esta fatia entrega somente inventário, reconciliação contratual e validador estrutural executável para ownership, quotas, finalização/cancelamento, exportação de evidências, reconciliação de órfãos e limpeza controlada de ReviewRuns. Ela **não** implementa runtime de containers/volumes/processos, leases reais, quotas, cancelamento, exportação, reconciliação, limpeza nem crash injection. O status permanece `contract_only_not_implemented`; zero itens são `verified` ou `homologated`.

Contrato ≠ prova. O validador rejeita violações estruturais, mas não executa Docker/Kiri, browser, mídia, processos ou cancelamento real. Homologação futura exige duas revisões concorrentes, recursos alheios de controle, injeção de cancelamento/crash em cada fronteira mutante, limites reais de RAM/disco/duração/mídia e evidência medida/exportada.

## Reconciliação com contratos existentes

| Fonte | O que já cobre | Composição em REV-015 |
| --- | --- | --- |
| REV-004 | Preparação/instalação compartilhada, `installationId`, leases de consumidor e proibição de parar/atualizar engine externo silenciosamente. | REV-015 consome leases/ownership de preparação sem transformar engine/cache compartilhado em recurso descartável do review. |
| REV-007 | Ledger por `runId`/`attemptId`, intenção antes de dispatch e proibição de replay de resultado incerto. | Cancelamento/limpeza/exportação usam a mesma disciplina de intenção, tentativa e incerteza. |
| REV-009 | Artefato durável completo antes de publicação; parciais nunca anunciados como disponíveis. | Evidências são importadas/persistidas antes de remover recursos; exportação incompleta bloqueia entrega total. |
| REV-012 | Entrega à sessão original, tombstones e reconciliação de publicação. | Limpeza/expiração respeita artefatos já entregues/fixados e não apaga tombstones/resultados incertos. |

## Inventário funcional exigido

A issue exige gerenciamento por `reviewRunId` de containers, volumes, redes, processos e temporários, com `installationId`, leases e referências a caches compartilhados. O contrato estrutural cobre:

1. ownership e geração de recursos por `reviewRunId`/`attemptId`/`installationId`, distinguindo exclusivos, compartilhados leased e externos intocáveis;
2. quotas separadas de engine, execução e evidências, com limites runtime/preflight/monitoramento e impacto dimensionado;
3. reserva mínima para relatório e índice de artefatos; vídeo truncado/incompleto quando faltar espaço sem apagar resultados disponíveis;
4. cancelamento com intenção persistida, bloqueio de novas ações, término cooperativo, prazo para finalizar reports/mídia, encerramento restante e confirmação observada;
5. importação/persistência de evidências antes de remover recursos; falha conserva recuperação viável ou registra perda/incompletude;
6. reconciliação de órfãos após crash por ownership/estado real, mantendo locks/resultados incertos até esclarecimento;
7. isolamento entre reviews e preservação de instalação/cache/engine usados por outros; nunca prune global nem stop do daemon;
8. limpeza/expiração somente de ownership confirmado, respeitando leases, retenção, artefatos publicados/fixados e tombstones.

## Invariantes estruturais

O contrato executável está em [`rev015-resources-contract.json`](rev015-resources-contract.json) e o validador em `apps/desktop/scripts/validate-rev015-resources-contract.mjs`. Invariantes principais:

- nenhum volume de trabalho, browser profile ou contexto é compartilhado entre duas revisões;
- recursos externos ao Praxis ou sem ownership confirmado nunca são removidos;
- cancelamento de um consumidor/review não interrompe outro review nem instalação/cache/engine compartilhado;
- timeout sozinho não prova término; estado final exige observação ou permanece incerto;
- intenção de cancelamento/limpeza/exportação é persistida antes da mutação e resultado incerto não é repetido automaticamente;
- evidências são exportadas/importadas antes da remoção dos recursos de origem; exportação incompleta impede apresentação de entrega totalmente aceita;
- quota excedida identifica dimensão/impacto, preserva resultados disponíveis e nunca aciona limpeza global;
- órfãos são reconciliados por labels/ownership e estado real, sem apagar locks às cegas nem recursos alheios.

## Verificação futura necessária

A implementação real precisa testar isolamento/leases com duas revisões concorrentes e recursos alheios de controle; injetar cancelamento/crash em instalação, build, teste, captura e exportação; exercitar RAM/disco/duração/mídia em limites suportados; e verificar ledger, artefatos e publicações após retomada. Contrato/mocks não contam como homologação. Sem ambiente representativo, a capacidade permanece bloqueada.
