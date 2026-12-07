# REV-012 — avaliação e contrato estrutural de entrega/recuperação

Data: 2026-12-05. Fonte normativa: issue [#929](https://github.com/Personed/Praxis/issues/929), contratos REV-007 e REV-009 já integrados em main.

## Persistência e leitura por cursor

`ReviewDeliveryStore` grava o resultado final e a intenção de entrega na mesma linha SQLite. O `attemptId` fica nulo se o run terminou antes de iniciar uma tentativa. A publicação grava `review.result` no event-store da sessão admitida e fixa seu cursor na mesma transação. O renderer deduplica os eventos pela identidade do resultado, inclusive quando duas revisões pertencem ao mesmo turno. `getResult` lê o resultado assim que estiver selado, sem publicar um evento ou iniciar um turno.

Uma sessão arquivada mantém a entrega no histórico e suprime a notificação imediata. Excluir a sessão remove resultado, outbox e evento e conserva somente o ID da revisão removida e o horário da remoção. O ID fica reservado para impedir que uma nova execução seja confundida com a revisão anterior. O resultado inclui a completude registrada na importação de cada artefato. A disponibilidade para leitura depende da verificação dos bytes pelo host.

O runner de browser encerra o ciclo e grava a intenção na mesma transação. Depois do commit, publica `review.result` e notifica a sessão de origem. Ao iniciar, o sidecar recupera intenções pendentes antes de registrar o IPC. Uma falha ao publicar uma entrada conserva a intenção para nova tentativa e permite recuperar as demais.

O revisor Pi que recebe o bundle opt-in vincula a sessão filha e inicia a tentativa antes do prompt do filho. O resultado terminal, a tentativa e a intenção de entrega são confirmados juntos. O `wait` lê os fatos persistidos no mesmo escopo e devolve o resultado mesmo em uma nova instância do runtime. A notificação visual reaproveita o evento gravado e segue um caminho separado da resposta do `wait`.

Os testes reabrem uma base SQLite, injetam falha ao gravar a intenção e ao gravar o cursor, simulam perda da notificação após o commit e exercitam duas sessões, reentrega divergente, arquivamento, exclusão e artefato parcial. Os testes do runner e do timeline conferem a ordem entre gravação e notificação e a projeção de uma entrada quando histórico e evento ao vivo se sobrepõem. Os testes Pi usam uma sessão de modelo simulada e recuperam resultados de sucesso e falha por `wait`. A reconciliação de processos e recursos e a prova em pacote Tauri seguem na #929. Reabrir recupera estado persistido. A execução de modelo com o aplicativo fechado exigiria um serviço independente.

## Recuperação de tentativa Pi

O host registra o PID do sidecar na transação que abre a tentativa Pi. Na inicialização, consulta o PID das tentativas sem resultado. Quando o sistema operacional informa que o processo não existe, a tentativa recebe o estado `interrupted` e o resultado da interrupção entra na fila da sessão original na mesma transação. Uma reserva de comando sem resultado continua incerta e não pode ser despachada novamente. O processamento segue para a próxima tentativa se o SQLite recusar a gravação.

Um PID presente ou inacessível não confirma a identidade do processo. Essas tentativas continuam sem conclusão observada. Essa recuperação cobre tentativas Pi com registro de proprietário. A reconciliação de processos externos, leases e recursos do Kiri segue na [REV-012](https://github.com/Personed/Praxis/issues/929).

## Limite anti-fabricação

O inventário e os exemplos abaixo descrevem o contrato estrutural original. O status `contract_only_not_implemented` se refere aos exemplos no JSON. A implementação SQLite acima tem testes próprios.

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
