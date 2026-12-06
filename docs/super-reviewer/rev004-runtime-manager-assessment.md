# Avaliação REV-004 — RuntimeManager Kiri com preparação persistente

Data: 2026-12-05. Fonte normativa: issue [#925](https://github.com/Personed/Praxis/issues/925), épico [#921](https://github.com/Personed/Praxis/issues/921), inventário REV-001 em `persona-inventory.md`, matriz/harness REV-002 em `kiri-bootstrap-assessment.md` e contrato de produto em `installation.md`.

## Escopo desta fatia

Esta fatia entrega somente inventário, reconciliação contratual e validador estrutural executável para o RuntimeManager Kiri. Ela **não** implementa serviço Rust/sidecar, download, instalação, supervisão MSI/WSL, leases reais, reconciliação de processos, diagnóstico exportável, smoke nem integração com o produto. O status permanece `contract_only_not_implemented`; zero itens são `verified` ou `homologated`.

Contrato ≠ prova. O validador rejeita violações estruturais do contrato, mas não executa instalador, engine, WSL, container ou reinício real. Qualquer homologação futura continua exigindo execução medida na matriz real, com hashes medidos no momento da execução, crash/cancel injection e evidência exportável.

## Reconciliação com o que já existe

| Fonte | O que já cobre | Limite respeitado por REV-004 |
| --- | --- | --- |
| REV-001/`persona-inventory.md` | Inventaria `kiri.rs`, `preparation.rs`, `prepare-operation.mjs`, `prepare-protocol.mjs`, downloader/pin e supervisionamento Persona como base de adaptação. | Implementação no Persona não implica homologação Praxis; origem/licenças e lacunas permanecem explícitas. |
| REV-002/`kiri-bootstrap-assessment.md` | Homologa mecanismos de bootstrap e smoke de runtime; o harness `probe-kiri-bootstrap.mjs` mede hash no momento da execução e exige container real antes de `runtime-pass`. | REV-004 não rediz prova de plataforma nem promove `runtime-pass` a homologação; só usa mecanismos comprovados quando existirem. |
| `installation.md` | Define experiência automática, pipeline determinístico, estados persistentes, erro estruturado e regras anti-prune/anti-janela externa. | REV-004 transforma esse contrato de produto em entidades/validação estrutural sem implementar o serviço. |
| REV-005/REV-007 | Contratam contexto e ledger de revisões. | REV-004 pertence à preparação de ambiente compartilhada por instalação; não redefine journal de ReviewRun nem captura de contexto. |

## Inventário funcional exigido pela issue

A issue pede uma camada única de ownership e protocolo persistente para preparação. O contrato estrutural cobre:

1. API interna proposta `ensureReady`, `getOperation`, `readEvents`, `cancelConsumer`, `retry` e `exportDiagnostics`; os nomes são contrato Praxis, não comandos existentes do Kiri.
2. Identidades duráveis `requestId`, `operationId`, `installationId`, `consumerId`, revisão, sequência de eventos, manifesto, ownership, checkpoint e diagnósticos.
3. Fases determinísticas: detectar, preflight, baixar, verificar, instalar, configurar SO/engine, iniciar, preparar imagens e verificar capacidades.
4. Estados persistentes para autorização nativa, reinício, cancelamento, bloqueio e resultado incerto.
5. Single-flight por instalação e leases por consumidor; consumidores compatíveis compartilham preparação sem perder interesses individuais.
6. Separação de instalação gerenciada e externa, endpoint explícito e preservação de contexto/recursos do usuário.
7. Intenção persistida antes de despacho mutante; resultado observado separado; crash/reboot reconcilia estado real antes de repetir mutação incerta.
8. READY somente depois de capacidades requeridas verificadas; binário instalado ou endpoint respondendo não basta.
9. Erros tipados com etapa, causa observada, impacto, ação, exit code/stderr sanitizado e `diagnosticId`, sem segredos.
10. Atualização coordenada somente quando consumidores permitirem; troca de binário não é rollback de migração de dados.

## Invariantes estruturais do contrato

O contrato executável está em [`rev004-runtime-manager-contract.json`](rev004-runtime-manager-contract.json) e o validador em `apps/desktop/scripts/validate-rev004-runtime-contract.mjs`. Invariantes principais:

- O store registra cada `requestId`, inclusive os pedidos que aderem a uma preparação compartilhada. A repetição recupera a operação original com a mesma identidade, e um consumidor cancelado mantém seu lease encerrado. A migração reconstrói os vínculos a partir do journal anterior.
- cada consumidor tem lease próprio; cancelar um consumidor não interrompe preparação necessária a outro;
- intenção mutante é persistida antes do despacho e nunca é repetida automaticamente quando o resultado ficou incerto;
- `ready` exige probes de capacidade explícitos e pins/digests do perfil; `binaryPresent` ou `endpointResponding` isoladamente não provam prontidão;
- instalação externa não pode ser atualizada/parada silenciosamente; endpoint é explícito e nenhum cleanup usa prune global ou muda contexto Docker global;
- Windows/bootstrap automático só pode declarar método comprovado pela REV-002; assistente/janela externa não é prova de bootstrap silencioso;
- reboot/cancelamento/resultado incerto são estados persistentes e recuperáveis, não hipóteses de sucesso;
- exportação de diagnóstico permanece local/sanitizada e não envia logs a terceiros automaticamente.

## Verificação futura necessária

Para sair de `contract_only`, a implementação real precisa executar protocolo, idempotência, concorrência, checkpoints, transições e resultado incerto com fixtures controladas; integração real de aquisição/prontidão na matriz aprovada; interrupção/reabertura em cada fronteira mutante; cache, cancelamento, artefato inválido e engine existente. A evidência deve separar mocks/contrato, Kiri real, pacote Tauri real e avaliação com modelo real. Sem ambiente representativo, a capacidade fica bloqueada, nunca aprovada.

## Espera pela preparação na revisão de diff

O cliente TypeScript aceita a admissão `preparing` antes da seleção do artefato e acompanha a operação persistida por `operationId`. A resposta `ready` exige a etapa de verificação de capacidades, a versão, o manifesto e o SHA-256 do artefato. Uma operação que precisa de ação do sistema ou reinício devolve o checkpoint observado para a revisão.

Cada revisão de diff mantém uma identidade de consumidor própria até encerrar e libera sua reserva ao terminar. As provas deste fluxo usam respostas controladas de reverse-RPC para simular a primeira preparação, a operação compartilhada, o bloqueio e a interrupção da espera. A homologação de instalador, engine e pacote continua nas provas das plataformas correspondentes.
