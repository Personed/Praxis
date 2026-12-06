# REV-003 hidden-view — design do probe e do validador

Data: 2026-12-06. Estado: `design_only_not_implemented`. Este documento não executa probe, não produz evidência hidden-view e não altera READY/homologação. Ele define o desenho mínimo para implementar o probe; a microfatia produtiva inicial já existe, mas ainda não está integrada end-to-end nem validada pelo probe.

## Escopo de plataforma decidido pelo owner

A homologação final REV-003 é **scoped to Linux x64 by owner decision; multiplatform documented out of scope**. Isso não apaga as dívidas multiplataforma: Windows continua dependente de suporte upstream de first-run, macOS hosted permanece documentado como insuficiente e a cláusula anti-inflação continua ativa. Hidden-view proof execution, temporal stability N=5 e convergência consumidor-final continuam exigidos. Qualquer expansão multiplataforma futura exige prova nova em perfil completo.

## Fatos arquiteturais observados

1. No caminho Tauri/sidecar atual, `RemoteWebContentsView.setVisible(false)` interrompe a screencast visual (`stopScreencast`). Essa screencast é consumo visual da view, não uma captura contínua independente.
2. A microfatia produtiva inicial criou `ReviewRunCaptureOwner`/`ReviewRunCaptureRegistry`, com polling CDP independente, identidade `reviewRunId`/`captureSessionId`, eventos incrementais duráveis, frames hash-indexados e finalização controlada/fail-closed. A integração dessa infraestrutura ao ciclo de vida completo de uma ReviewRun/RuntimeManager real ainda precisa ser exercitada pelo probe/produto.
3. O `BrowserWindow` do shim Node/sidecar não é a janela Tauri real. A microfatia adicionou reverse-RPC nativo para `get_state`/`minimize`/`restore` e um monitor factual de transições; o cache síncrono do shim é projeção eventual dessa fonte. O probe precisa usar essa instrumentação nativa, nunca o antigo default mockado.
4. `capturePage(..., { stayHidden: true })` e CDP screenshot podem apoiar captura sem alterar visibilidade, mas isso sozinho não demonstra continuidade temporal nem ownership produtivo.

## Pré-requisitos produtivos antes do probe

O probe só pode ser produtivo depois que a implementação real fornecer:

- uma captura contínua cujo owner é a execução ReviewRun/RuntimeManager, nunca o componente visual — infraestrutura inicial implementada, ainda sem integração produtiva end-to-end comprovada;
- identidade estável `reviewRunId` + `captureSessionId` em todos os eventos, checkpoints e artefatos;
- eventos factuais de transição para `tab_deselected`, `window_minimized` e `conversation_switched`;
- instrumentação real de minimização da janela Tauri — reverse-RPC nativo e monitor factual implementados, ainda a exercitar no probe real;
- finalização controlada de artefatos nas paradas de owner e comportamento fail-closed quando o container for removido forçadamente;
- nenhuma dependência da visibilidade da view para continuar capturando dentro da mesma ReviewRun.

Sem esses pré-requisitos, qualquer passe é apenas harness/prova de conceito e deve ser rotulado assim, nunca como evidência produtiva hidden-view.

## Desenho do probe Linux x64

Plataforma inicial: Linux x64 completo, em runner com janela Tauri real e browser remoto produtivo. O probe executa seis cenários positivos independentes:

1. `tab_deselected`: a aba hospedeira é deselecionada; a view fica oculta sem destruir o browser target;
2. `panel_suppressed_by_overlay`: o painel/browser target é suprimido por overlay sem destruir o browser target;
3. `window_minimized`: a janela Tauri real é minimizada e depois restaurada;
4. `window_hidden`: a janela Tauri real é ocultada e depois reexibida;
5. `native_set_visible_false`: a view nativa recebe `setVisible(false)` sem parar a captura owner-separated;
6. `conversation_switched`: a conversa muda dentro da mesma ReviewRun; a troca de conversa sozinha não encerra a captura.

Cada cenário segue a ordem temporal fixa:

1. owner da run inicia `captureSessionId` antes da ocultação;
2. checkpoint `beforeHidden` em estado `visible`;
3. transição real para o estado `hidden` sob teste;
4. checkpoint `duringHidden` em estado `hidden`;
5. restauração/retorno para `visible`;
6. checkpoint `afterHidden`;
7. finalização controlada e exportação dos artefatos antes de qualquer remoção de recursos.

A página fixture deve renderizar o marcador visual `hidden-view-rgba-v1`: uma faixa preto/branco no canto superior esquerdo com células de 8×8 pixels, 16 bits fixos de magic seguidos por um contador uint32 monotônico em big-endian. O marcador precisa aparecer sem escala/recorte no vídeo e a página também deve alterar pixels ao longo do tempo. O log de captura registra `sequence`, `videoOffsetMs`, `frameMarker` e `observedVisibility`; os três checkpoints precisam ser estritamente monotônicos. O vídeo final precisa cobrir o intervalo oculto e ser reproduzível por medição independente.

## Artefatos mínimos por cenário

- vídeo finalizado e reproduzível, cobrindo antes/durante/depois;
- screenshot final no checkpoint `afterHidden`;
- trace ou log CDP da mesma execução;
- event log com transições `capture_started`, ocultação e restauração correlacionadas ao mesmo `reviewRunId`/`captureSessionId`;
- manifest por cenário com `runId`/`attemptId` factuais daquela execução independente, plataforma/arquitetura, hashes SHA-256, tamanhos e referências de artefatos; correlação externa de CI/observação, quando presente, fica separada em `externalCorrelation` e nunca é fonte de verdade de proveniência;
- medição independente `ffprobe` de duração, suficiente para cobrir o último checkpoint.

## Consolidação final dos artefatos

O assembler probe-side não confia apenas nos metadados dos pacotes por cenário. Para cada cenário ele recebe o `artifactRoot` correspondente, verifica primeiro que os bytes de origem batem com SHA-256/tamanho declarados, copia os artefatos para um root único de evidência sob `scenarios/<índice>/`, reescreve os paths relativos sem usar dados não validados como componente de path e só então monta o documento final. A escrita do documento acontece somente depois do validador canônico passar com `--root`, incluindo bytes/hash, duração `ffprobe` e marcador visual independente. Se qualquer etapa falhar, nenhuma evidência final é escrita. O validador também compara o conteúdo dos artefatos empacotados (`eventLog`/`manifest`) com os metadados embutidos no documento e rejeita divergência pós-packaging, artefato JSONL inválido, screenshot sem assinatura PNG ou paths/refs duplicados dentro do cenário.

## Orquestração probe-side dos cenários

`orchestrate-rev003-hidden-view-probe.mjs` é a composição probe-side preparada para o probe real, não uma execução de probe. Ele fixa a matriz dos seis estados hidden obrigatórios (`tab_deselected`, `panel_suppressed_by_overlay`, `window_minimized`, `window_hidden`, `native_set_visible_false`, `conversation_switched`) e exige um `reviewRunBrowserDriver.runScenario` que use o caminho produtivo `ReviewRunBrowserRunner` e execute controles factuais de transição/restauração — nunca claims textuais. Para cada cenário, o orquestrador recebe `captureDir`/`tracePath` mais o par factual `runId`/`attemptId` daquela execução independente, invoca o adapter canônico de encoding/packaging, coleta os `artifactRoot`s e só então chama o assembler canônico com a matriz negativa medida. O orquestrador não fabrica `stopContract`: não há input externo desse contrato: os fatos de lifecycle são derivados da matriz negativa medida; invariantes de continuação hidden/conversation são verificadas durante a execução e adicionadas à saída com proveniência explícita, nunca aceitas como declaração anterior. Ele não aceita controles negativos não medidos, não executa nada sem um driver produtivo e continua sem produzir evidência, READY ou homologação.

O driver produtivo `ReviewRunHiddenViewDriver` já existe em main e compõe controles/confirmações factuais para os seis estados, mas o orquestrador ainda não foi executado como probe real em CI Linux x64. Isso é mecanismo/instrumentação implementado, não execução do probe, não evidência e não homologação.

## Execução em CI Linux x64

O contrato/design específico do workflow de execução está em [`rev003-hidden-view-probe-ci-design.md`](rev003-hidden-view-probe-ci-design.md) e [`rev003-hidden-view-probe-ci-contract.json`](rev003-hidden-view-probe-ci-contract.json). A execução real continua proibida até revisão/aprovação desse contrato e implementação posterior do workflow.

## Controles negativos obrigatórios

A matriz negativa precisa demonstrar parada obrigatória em:

- fechar a tab hospedeira;
- fechar o workspace;
- cancelar a ReviewRun;
- concluir a ReviewRun;
- remover o container/recurso de execução.

Paradas controladas pelo owner precisam finalizar artefatos e registrar outcome de controle negativo. Remoção forçada do container/recurso é fail-closed: ela deve interromper captura, mas não pode ser apresentada como prova hidden-view finalizada.

## Validador independente

O validador host-side deve falhar fechado quando:

- owner não for ReviewRun/RuntimeManager ou a view parecer dona da captura;
- algum checkpoint antes/durante/depois estiver ausente, fora de ordem ou com visibilidade incorreta;
- `sequence`, `videoOffsetMs` ou `frameMarker` não forem estritamente monotônicos;
- eventos de transição não pertencerem ao mesmo `reviewRunId`/`captureSessionId`;
- a troca de conversa não observar conversas diferentes dentro da mesma run;
- o vídeo não estiver finalizado/reproduzível, não cobrir o checkpoint final ou não incluir intervalo oculto;
- hashes/tamanhos do manifest não conferirem byte-for-byte com os artefatos exportados;
- algum gatilho obrigatório da matriz negativa não parar captura;
- o frame decodificado independentemente em qualquer checkpoint não contiver exatamente o `frameMarker` registrado nos metadados;
- remoção forçada for reportada como prova finalizada em vez de fail-closed.

## Implementação atual do driver

`ReviewRunHiddenViewDriver` usa o caminho produtivo `ReviewRunBrowserRunner` e compõe a ordem navigate/marker/checkpoint/transição/checkpoint/restauração/checkpoint para os seis estados. O runner confirma transições por observável factual independente e por evento correlacionado à mesma captura; falta de indução/confirmação é `infrastructure_inconclusive`, e falha de captura/artefato depois da transição confirmada é `proof_failed`. O overlay de probe é um overlay real no renderer que usa o lease factual de native surface e reporta observação pós-layout validada por IPC. Isso ainda não executa probe, não produz evidência e não altera claims.

## Integração ReviewRun/RuntimeManager

O design específico de integração produtiva está em [`rev003-hidden-view-runtime-integration-design.md`](rev003-hidden-view-runtime-integration-design.md). A restrição central é que o review legado de diff não é um runner web REV-008 e não pode ser usado como callsite falso; a captura precisa ser coordenada pela execução ReviewRun real, com lease RuntimeManager e finalização antes de remover recursos.

## Estado atual do validador

`validate-rev003-hidden-view-evidence.mjs` é apenas o validador independente preparado para a futura evidência: ele verifica forma estrutural, ownership, proveniência independente `runId`/`attemptId` por cenário, checkpoints/monotonicidade registrada, cobertura dos estados obrigatórios, matriz negativa, hashes/tamanhos byte-for-byte, duração medida independentemente por ffprobe e, quando executado com `--root`, extrai frames com ffmpeg para decodificar o marcador `hidden-view-rgba-v1` e compará-lo ao `frameMarker` de cada checkpoint. Ele ainda não executa probe, não produz evidência e não prova por si só que a captura produtiva existe; o probe real continua dependente da microfatia produtiva de ownership/instrumentação.

## Escopo de claims

Mesmo um passe completo desse probe será inicialmente evidência Linux x64 hidden-view em uma revisão/run específica. Ele não é automaticamente READY produto-wide, não é suporte multiplataforma, não é estabilidade temporal entre workflow runs e não homologa REV-003 sem a consolidação adversarial correspondente.
