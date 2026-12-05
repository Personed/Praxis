# REV-012 — avaliação e contrato estrutural de entrega/recuperação

Data: 2026-12-05. Fonte normativa: issue [#929](https://github.com/Personed/Praxis/issues/929), contratos REV-007 e REV-009 já integrados em main.

## Limite anti-fabricação

Esta fatia entrega somente inventário, reconciliação contratual e validador estrutural executável. Ela **não** implementa outbox, projeção de eventos, reconciliação de runtime, reconexão por cursor, tombstones, integração de renderer/wait nem crash injection. O status permanece `contract_only_not_implemented`; zero itens são `verified` ou `homologated`.

Contrato ≠ prova. Um documento aceito pelo validador é apenas estruturalmente compatível; não demonstra entrega real, recuperação após crash, reconciliação de processo nem não duplicação em UI.

## Inventário e reconciliação

| Área existente | Observação em main | Consequência para REV-012 |
| --- | --- | --- |
| `agent-event-store.ts` | Já possui eventos append-only, cursor `rowid`, leitura paginada e idempotência parcial por chave. | É base de cursor/reconexão, mas não outbox de revisão nem reconciliação de entrega final. |
| REV-007 | Contrata proveniência imutável `runId`/`attemptId`, intent antes de dispatch e resultado incerto sem replay automático. | REV-012 consome essas identidades e não redefine lifecycle/comandos. |
| REV-009 | Contrata importação durável, completude, digest e escopo de artefatos. | REV-012 só publica mídia depois de importação durável; mídia ausente/incompleta nunca é anunciada como disponível. |
| Runtime/projeção atual | Há projeção de stream e wait do agente pai, mas não outbox REV-012 nem política completa de sessão arquivada/removida. | Implementação real fica fora desta fatia. |

## Invariantes contratuais principais

1. Resultado final e intenção de publicação são persistidos antes de qualquer notificação visual.
2. Entrega usa `idempotencyKey` e cursor do event-store; replay da mesma chave com payload divergente é rejeitado.
3. Entrega e reconciliação voltam somente à sessão/origem capturada na admissão; nunca migram para a conversa ativa.
4. Card/renderer é projeção idempotente e não cria turno oculto do modelo; o pai continua recebendo resultado por `wait`.
5. Referências de mídia só são publicadas após importação durável completa; parciais/ausentes permanecem explícitas.
6. Crash entre persistência/outbox/renderer é reconciliável sem duplicar resultado nem repetir mutação de resultado incerto.
7. Restart classifica recurso/processo como ativo, perdido ou incerto; nova execução recebe IDs novos e preserva histórico.
8. Sessão arquivada/removida usa política explícita de tombstone/retenção; renderer ausente/janela fechada não redireciona entrega.
9. Recuperação após reabrir não significa continuar raciocínio com aplicativo totalmente fechado; serviço independente é capacidade futura.

## Cobertura estrutural nesta fatia

| Pedido da #929 | Estado nesta fatia |
| --- | --- |
| Persistir resultado e intenção antes da notificação | Contrato e máquina estrutural de outbox. |
| IdempotencyKey/cursor para entrega e reconexão | Invariantes executáveis no validador. |
| Mídia somente após importação durável | Integração contratual com REV-009. |
| Reconciliar runs/recursos após restart | Contrato de reconciliation; sem runtime real. |
| Sessão arquivada/removida/renderer ausente sem redirecionar | Política estrutural e fixtures. |
| Nova execução com novos IDs e sem replay de incerteza | Invariantes executáveis. |
| Resultado na sessão original sem duplicação | Fixture estrutural; sem UI/prova real. |
| Crash injection/replay/payload divergente/concorrência | Não executados; exigem implementação real. |

## Artefatos desta fatia

- `rev012-delivery-contract.json`: contrato canônico estrutural e fixtures válidos estruturalmente.
- `apps/desktop/scripts/validate-rev012-delivery-contract.mjs`: validador estrutural executável.
- `apps/desktop/scripts/validate-rev012-delivery-contract.test.mjs`: testes de aceitação estrutural e falhas obrigatórias.
