# REV-003 hidden-view — design de integração ReviewRun/RuntimeManager

Data: 2026-12-06. Estado: `coordinator_package_import_conversation_wiring_window_invariant_runner_spine_and_raw_finalizer_implemented_probe_not_executed`. Este documento não executa probe, não produz evidência hidden-view, não altera READY e não homologa REV-003.

## Restrição arquitetural observada

A integração não pode ser improvisada em um callsite qualquer:

1. `startReviewRunBrowserCapture` existe em main e a espinha `ReviewRunBrowserRunner` já o inicia/para pelo coordenador em uma execução running real, mas esse caminho ainda não foi exercitado por probe produtivo;
2. o `startAgentReview` legado não é um callsite válido para esta prova: ele revisa um diff com perfil read-only, não cria nem possui um browser target da run, e não habilita as ferramentas browser mutáveis necessárias para investigação web;
3. `ReviewLedgerStore`/`ReviewExecutionStore` persistem ciclo de vida e fatos, mas não são por si só um runner REV-008;
4. o RuntimeManager REV-004 prepara e concede leases do ambiente compartilhado; ele não deve virar owner de frames nem duplicar o lifecycle da ReviewRun.

Portanto a integração produtiva precisa de um coordenador explícito no lado da execução ReviewRun, sem fingir que o review legado já é o runner web.

## Ownership e fronteiras

O owner da captura é a execução ReviewRun (`review_run_execution`), materializada por um `ReviewRunCaptureCoordinator` interno do sidecar/ReviewService. O componente visual permanece consumidor apenas.

| Componente | Responsabilidade | Não pode |
| --- | --- | --- |
| `ReviewRunCaptureCoordinator` | validar escopo/attempt no ledger, adquirir lease RuntimeManager, iniciar capture owner antes da primeira mutação browser, ordenar finalização e paradas obrigatórias | fabricar estado hidden, omitir falha de captura ou finalizar prova após erro |
| `ReviewRunCaptureOwner` | polling/screencast contínuo independente da visibilidade, frames/eventos incrementais duráveis | depender de `WebContentsView.setVisible`, ser controlado pelo renderer visual ou continuar após stop obrigatório |
| RuntimeManager REV-004 | preparar runtime, emitir lease/consumer lifecycle, cancelar preparação compartilhada | possuir captura, escolher digest/profile por consumer ou transformar falha de captura em ready |
| Runner REV-008/probe produtivo | executar cenário browser, marcar checkpoints e fornecer fatos de transição | ser tratado como owner visual nem pular finalização antes de remover recursos |
| finalizador produtivo raw | exportar frames hash-indexados, eventos, trace/CDP, checkpoints, owner manifest e stopContract derivado do owner factuals para importação verificada | encodar vídeo, declarar prova, alterar ownership ou reescrever eventos factuais |
| adapter probe-side de encoding/packaging | transformar artefatos brutos exportados em vídeo reproduzível e `evidencePackage` visual | ser dependência de produção, declarar prova sozinho ou reescrever fatos brutos |

## Sequência obrigatória da integração

1. a ReviewRun deve estar admitida e ligada no ledger com `sourceSnapshotId` e `sessionScope` válidos;
2. a execução cria uma attempt pelo `ReviewExecutionStore`; IDs `reviewRunId`, `attemptId` e `captureSessionId` são únicos e estáveis;
3. o coordenador adquire lease RuntimeManager com `consumerId` derivado da run e espera readiness real; proveniência de manifesto/digest continua saída do RuntimeManager, nunca input do consumidor;
4. a criação/exposição inicial da tab alvo é setup de target e não navegação/mutação de página; somente depois do ambiente/lease e antes da primeira navegação/mutação browser da run, o coordenador chama `startReviewRunBrowserCapture` para o `tabId` pertencente à run;
5. o runner executa a investigação. As transições factuais já instrumentadas (`tab_deselected`, `view_hidden`, `window_minimized`) alimentam o mesmo capture owner; `conversation_switched` precisa ser ligado ao fato real de troca de conversa sem encerrar a capture session;
6. checkpoints `beforeHidden`, `duringHidden` e `afterHidden` são gravados pelo owner com marcadores, offsets monotônicos e visibilidade derivada do log factual de transições, nunca fornecida como claim pelo runner;
7. em conclusão, o coordenador para o owner com `complete_review_run`, espera flush/finalização e só então libera lease RuntimeManager/remove recursos;
8. em cancelamento, falha de infraestrutura, fechamento da tab/workspace ou remoção do recurso, o coordenador aplica a parada obrigatória correspondente. Remoção forçada permanece fail-closed e nunca vira prova finalizada;
9. o resultado da attempt e da ReviewRun só pode avançar para coleta/conclusão depois que os artefatos obrigatórios foram finalizados e importados ou depois que a falha foi registrada honestamente.

## Pacote de artefatos exigido

A finalização produtiva não monta o `evidencePackage` visual. Ela exporta, por cenário, artefatos brutos medidos e verificáveis:

- frames PNG hash-indexados e `frames/index.jsonl`;
- `events.jsonl` com `reviewRunId`/`captureSessionId` consistentes e transições factuais;
- trace/log CDP fornecido pela orquestração da mesma execução;
- checkpoints e owner manifest;
- stopContract derivado do owner manifest factual;
- manifest produtivo com `runId`, `attemptId`, hashes e tamanhos medidos no momento da execução.

A materialização probe-side então precisa montar o `evidencePackage` compatível com `validate-rev003-hidden-view-evidence.mjs`: vídeo finalizado/reproduzível cobrindo antes/durante/depois, screenshot final do checkpoint `afterHidden`, trace correlacionado, event log, manifest e matriz negativa de paradas obrigatórias.

Por decisão arquitetural registrada depois da integração da espinha, produção nunca encoda vídeo: nem com ffmpeg solto no host nem como dependência de produção no runtime Kiri. O finalizador produtivo exporta somente artefatos brutos medidos da captura — frames hash-indexados, índice, eventos, trace/CDP, checkpoints, owner manifest e stopContract derivado do owner factual — em layout canônico para importação verificada no ledger REV-009. Encoding/empacotamento visual/validação de vídeo são exclusivamente probe-side, consumindo artefatos exportados do ledger em ambiente controlado de prova. Enquanto esses artefatos brutos e a materialização probe-side não existirem de ponta a ponta, qualquer resultado é infraestrutura parcial, nunca prova hidden-view.

## Integração factual de conversa

O escopo da captura pressupõe como invariante uma única janela Tauri e uma única conversa ativa por vez. Essa premissa é estrutural hoje: o shell cria apenas a janela `main` e `tauri.conf.json` não declara janelas adicionais. O broadcast factual de conversa para capturas ativas depende dessa invariante; qualquer evolução multi-window/multi-conversation-ativa exige redesign explícito do roteamento antes de probe ou evidência.

`conversation_switched` deve ser registrado quando a conversa ativa muda no host enquanto a mesma ReviewRun continua. O evento precisa conter a conversa anterior/nova ou uma identidade factual equivalente, sem parar captura. Trocar de conversa não atravessa cancelamento/conclusão da run, fechamento da tab hospedeira/workspace nem remoção do container/recurso.

## Atualização de implementação parcial

A invariante single-window/single-active-conversation está documentada e coberta por assertion estrutural do shell. O `ReviewRunCaptureCoordinator` já existe como primitivo produtivo e exige/importa artefatos empacotados pelo finalizador no `ReviewArtifactStore` antes de settle da attempt e release do lease. A conversa ativa do renderer agora é reportada por IPC validado ao `ReviewRunCaptureRegistry`; o owner registra `conversation_switched`/`conversation_resumed` com conversa anterior/nova e não para a captura. A espinha produtiva `ReviewRunBrowserRunner` já consome uma ReviewRun admitida/running no ledger real: cria uma tab browser real, a torna visível como setup do alvo antes da captura, inicia o coordenador/lease antes da primeira mutação de página, executa passos explícitos (`navigate`, `hide`, `show`, checkpoints), pode ligar `ReviewRunHiddenViewRawFinalizer` quando recebe `hiddenState`/`tracePath` da orquestração; o stopContract é derivado do owner manifest factual e só avança o lifecycle para collection depois da finalização/importação. Isso continua sem runner REV-008 completo, sem probe executado, sem vídeo materializado/validado probe-side e sem evidência/homologação.

## Implementação mínima subsequente

1. usar a espinha `ReviewRunBrowserRunner` com o finalizador produtivo de artefatos brutos no primeiro probe produtivo, nunca em um harness que conte como prova;
2. materializar encoding/empacotamento visual exclusivamente no probe-side a partir dos artefatos exportados do ledger;
3. somente depois executar os cenários Linux x64 e validar independentemente com o validador de evidência.

## Estado de honestidade

Mesmo com coordenador, importação, wiring factual de conversa, invariante single-window, espinha `ReviewRunBrowserRunner` e finalizador produtivo de artefatos brutos implementados, esta linha não completa REV-008, não executa probe, não produz vídeo/evidencePackage visual real e não resolve sozinha a ausência de prova. Ela existe para estabelecer o caminho produtivo ledger→lease/captura→browser→finalização/importação sem integração falsa no review legado ou prova de harness rotulada como produtiva.
