# Avaliação REV-006 — perfil de revisão e roteamento real do Pi para Kiri

Data: 2026-12-05. Fonte normativa: issue [#931](https://github.com/Personed/Praxis/issues/931), épico [#921](https://github.com/Personed/Praxis/issues/921), especificação/plano do Super Revisor e contratos REV-004/005/007/012/015.

## Escopo desta fatia

Esta fatia entrega somente inventário, reconciliação contratual e validador estrutural executável para perfil de revisão, roteamento Pi→Kiri, contexto inicial, ferramentas confinadas, eventos e resultado estruturado. Ela **não** implementa provider, bridge, sessão filha, roteamento produtivo, IPC, ferramentas de projeto, eventos, wait/cancelamento nem integração Pi/Kiri. O status permanece `contract_only_not_implemented`; zero itens são `verified` ou `homologated`.

Contrato ≠ prova. O validador rejeita violações estruturais, mas não invoca Pi, não cria filho, não executa Kiri, não lê snapshot real, não valida modelo real nem prova ausência de execução no host. Homologação futura exige teste pelo callsite real, backend confinado, duas sessões/troca de aba/wait/cancelamento e regressão dos perfis existentes.

## Reconciliação de dependências

| Dependência | Papel composto por REV-006 |
| --- | --- |
| REV-004 | Preparação/disponibilidade do ambiente Kiri e lifecycle/cancelamento; REV-006 não instala nem prepara runtime. |
| REV-005 | Snapshot/contexto congelado transportado uma única vez na invocação; REV-006 não redefine captura nem overlay. |
| REV-007 | Ledger/lifecycle de revisão, achados, testes, proveniência e resultado incerto; REV-006 consome essas identidades sem redefini-las. |
| REV-012 | Entrega/wait preservam a sessão original e ids/idempotência; REV-006 exige que a resposta estruturada seja coletável pelo agente pai correto. |
| REV-015 | Recursos do filho têm ownership/generation e cancelamento sem ações pós-revogação; REV-006 não implementa quota nem reconciliação. |

## Inventário funcional exigido

A issue pede que uma ferramenta/ação de revisão roteie explicitamente o perfil para provider Kiri no callsite produtivo, mantendo provider nativo nos demais subagentes. O contrato estrutural cobre:

1. sessão filha exclusiva com `parentSessionId`, revisão/attempt e ids de origem imutáveis;
2. `ReviewContextBundle` e snapshot somente na invocação, sem memória/cookies/histórico de outra revisão;
3. modelo/provedor/esforço selecionados no Praxis, disponibilidade validada e diagnóstico sem fallback automático;
4. ferramentas de projeto encaminhadas ao ambiente Kiri designado, recusa fail-closed de terminal/arquivos do host e preservação dos perfis read-only existentes;
5. protocolo de papel: escopo/baseline fixos, inspeção de diff/contratos/chamadores, hipóteses por risco, investigações consolidadas e grau de comprovação;
6. revisão como padrão, patches somente quando solicitados e contenção de texto de projeto/logs como dados não autoritativos;
7. progresso/conclusão em eventos existentes, wait pelo pai correto sem turno oculto e abort/dispose ligados ao lifecycle/revogação.

## Invariantes estruturais

O contrato está em [`rev006-review-routing-contract.json`](rev006-review-routing-contract.json) e o validador em `apps/desktop/scripts/validate-rev006-review-routing-contract.mjs`. Invariantes principais:

- somente a entrada explícita de revisão usa provider Kiri; demais subagentes permanecem no provider nativo;
- uma revisão cria uma filha exclusiva e ids de origem não mudam em troca de aba, wait ou cancelamento;
- contexto/snapshot são recebidos uma única vez, na invocação, sem herança de memória, cookies ou sessão anterior;
- modelo/provedor/effort efetivos são exatamente os selecionados; indisponibilidade gera diagnóstico e nunca fallback silencioso;
- ferramenta ausente ou host fallback não é improvisada; perfis reviewer/debugger/ui-ux read-only permanecem inalterados;
- resultado contém escopo, achados ou ausência de achados, hipóteses separadas e limitações;
- cancelamento/abort/dispose revoga capacidades e impede ações novas depois da revogação.

## Verificação futura necessária

A implementação real precisa executar integração pelo callsite da ferramenta/ação real; confirmar provider, filha, contexto, backend confinado e modelo/effort efetivo; recusar ferramenta host; regredir perfis existentes; e cobrir duas sessões, troca de aba, wait, cancelamento e nova revisão sem memória anterior. Mocks ou contratos não contam como homologação do fluxo real.
