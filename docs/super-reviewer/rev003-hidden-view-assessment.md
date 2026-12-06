# REV-003 hidden-view — avaliação estrutural do contrato

Data: 2026-12-06. A fatia original de contrato **não** implementava captura de produção, não executava probe hidden-view e não alterava homologação. Ela registrou o contrato estrutural aprovado para uma futura prova.


## Escopo de plataforma decidido pelo owner

A homologação final REV-003 é **scoped to Linux x64 by owner decision; multiplatform documented out of scope**. Isso não apaga as dívidas multiplataforma: Windows continua dependente de suporte upstream de first-run, macOS hosted permanece documentado como insuficiente e a cláusula anti-inflação continua ativa. Hidden-view proof execution, temporal stability N=5 e convergência consumidor-final continuam exigidos. Qualquer expansão multiplataforma futura exige prova nova em perfil completo.

## Decisões de design registradas

1. a execução ReviewRun/RuntimeManager é a dona da captura contínua; o componente visual é apenas consumidor e nunca pode ser o owner;
2. `hidden` inclui aba deselecionada, painel supresso por overlay, janela minimizada/oculta e `setVisible(false)`; a prova mínima precisa cobrir aba deselecionada e janela minimizada;
3. trocar de conversa não interrompe captura dentro da mesma ReviewRun, mas essa continuação não atravessa o fim/cancelamento da run;
4. fechar a tab hospedeira ou workspace, cancelar/concluir a run, ou remover o container são paradas obrigatórias.

O desenho probe/validador posterior está em [`rev003-hidden-view-probe-design.md`](rev003-hidden-view-probe-design.md); ele permanece `design_only_not_implemented` e depende da microfatia produtiva.

`validate-rev003-hidden-view-evidence.mjs` existe como validador independente preparado, mas nenhuma evidência real foi executada com ele.

## Atualização de implementação produtiva parcial

A microfatia produtiva inicial implementou dois pré-requisitos, sem executar probe e sem evidência hidden-view:

1. `ReviewRunCaptureOwner`/`ReviewRunCaptureRegistry` criam captura contínua por polling CDP independente da visibilidade visual, com identidade `reviewRunId`/`captureSessionId`, eventos incrementais duráveis, frames hash-indexados e finalização/fail-closed sob ownership `review_run_execution`; o componente visual permanece consumidor e nunca owner;
2. a janela Tauri real expõe `minimized`, `visible`, `focused` e `maximized` por reverse-RPC ao sidecar, com monitor factual de transições e operações reais de minimizar/restaurar. O cache síncrono do shim é apenas projeção eventual dessa fonte nativa, não mais a fonte de verdade.

Escopo obrigatório: ainda falta integrar essa captura ao ciclo de vida de uma ReviewRun/RuntimeManager real, produzir vídeo/artefatos completos do probe, cobrir transições reais e validar independentemente. Esta atualização não é prova hidden-view, não é READY e não homologa REV-003.


## O que o contrato exigirá da evidência real

Uma futura prova precisa mostrar checkpoints antes/durante/depois da ocultação, eventos de transição na mesma execução, marcadores de frame e offsets monotônicos, vídeo finalizado/reproduzível cobrindo o intervalo oculto, trace/screenshot/log/manifest com hashes e medição independente, além de matriz de controle negativo para todas as paradas obrigatórias. Paradas controladas pelo owner precisam finalizar artefatos; remoção forçada do container é fail-closed e não pode ser apresentada como prova hidden-view finalizada.

Contrato ≠ prova. Esta fatia adiciona zero evidência executada, zero READY e zero homologação hidden-view/REV-003.
