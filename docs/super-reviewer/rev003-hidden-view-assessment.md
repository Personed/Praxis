# REV-003 hidden-view — avaliação estrutural do contrato

Data: 2026-12-06. Esta fatia **não** implementa captura de produção, não executa probe hidden-view e não altera homologação. Ela registra apenas o contrato estrutural aprovado para uma futura prova.

## Decisões de design registradas

1. a execução ReviewRun/RuntimeManager é a dona da captura contínua; o componente visual é apenas consumidor e nunca pode ser o owner;
2. `hidden` inclui aba deselecionada, painel supresso por overlay, janela minimizada/oculta e `setVisible(false)`; a prova mínima precisa cobrir aba deselecionada e janela minimizada;
3. trocar de conversa não interrompe captura dentro da mesma ReviewRun, mas essa continuação não atravessa o fim/cancelamento da run;
4. fechar a tab hospedeira ou workspace, cancelar/concluir a run, ou remover o container são paradas obrigatórias.

O desenho probe/validador posterior está em [`rev003-hidden-view-probe-design.md`](rev003-hidden-view-probe-design.md); ele permanece `design_only_not_implemented` e depende da microfatia produtiva.

`validate-rev003-hidden-view-evidence.mjs` existe como validador independente preparado, mas nenhuma evidência real foi executada com ele.

## O que o contrato exigirá da evidência real

Uma futura prova precisa mostrar checkpoints antes/durante/depois da ocultação, eventos de transição na mesma execução, marcadores de frame e offsets monotônicos, vídeo finalizado/reproduzível cobrindo o intervalo oculto, trace/screenshot/log/manifest com hashes e medição independente, além de matriz de controle negativo para todas as paradas obrigatórias. Paradas controladas pelo owner precisam finalizar artefatos; remoção forçada do container é fail-closed e não pode ser apresentada como prova hidden-view finalizada.

Contrato ≠ prova. Esta fatia adiciona zero evidência executada, zero READY e zero homologação hidden-view/REV-003.
