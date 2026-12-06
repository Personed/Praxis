# REV-003 hidden-view — design de integração ReviewRun/RuntimeManager

Data: 2026-12-06. Estado: `coordinator_package_import_conversation_wiring_window_invariant_and_browser_runner_spine_implemented_probe_not_executed`. Este documento não executa probe, não produz evidência hidden-view, não altera READY e não homologa REV-003.

## Restrição arquitetural observada

A integração não pode ser improvisada em um callsite qualquer:

1. `startReviewRunBrowserCapture` existe em main, mas ainda não é iniciado/parado por uma execução real de ReviewRun;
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
| adapter de encoding/packaging | transformar frames/trace/screenshot em vídeo reproduzível e `evidencePackage` | declarar prova, alterar ownership ou reescrever eventos factuais |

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

A finalização produtiva precisa montar, por cenário, um `evidencePackage` compatível com `validate-rev003-hidden-view-evidence.mjs`:

- vídeo finalizado/reproduzível cobrindo antes/durante/depois do estado hidden;
- screenshot final do checkpoint `afterHidden`;
- trace/log CDP correlacionado à mesma execução;
- `events.jsonl` com `reviewRunId`/`captureSessionId` consistentes e transições factuais;
- manifest com `runId`, `attemptId`, plataforma/arquitetura, hashes e tamanhos medidos no momento da execução;
- matriz negativa de paradas obrigatórias.

O adapter de encoding/packaging em preparação paralela pelo worker será injetado atrás de uma interface explícita. O coordenador não pode depender de ffmpeg solto no host nem de paths fora do root de evidências. Enquanto vídeo/trace/screenshot/evidencePackage não existirem de ponta a ponta, qualquer resultado é infraestrutura parcial, nunca prova hidden-view.

## Integração factual de conversa

O escopo da captura pressupõe como invariante uma única janela Tauri e uma única conversa ativa por vez. Essa premissa é estrutural hoje: o shell cria apenas a janela `main` e `tauri.conf.json` não declara janelas adicionais. O broadcast factual de conversa para capturas ativas depende dessa invariante; qualquer evolução multi-window/multi-conversation-ativa exige redesign explícito do roteamento antes de probe ou evidência.

`conversation_switched` deve ser registrado quando a conversa ativa muda no host enquanto a mesma ReviewRun continua. O evento precisa conter a conversa anterior/nova ou uma identidade factual equivalente, sem parar captura. Trocar de conversa não atravessa cancelamento/conclusão da run, fechamento da tab hospedeira/workspace nem remoção do container/recurso.

## Atualização de implementação parcial

A invariante single-window/single-active-conversation está documentada e coberta por assertion estrutural do shell. O `ReviewRunCaptureCoordinator` já existe como primitivo produtivo e exige/importa artefatos empacotados pelo finalizador no `ReviewArtifactStore` antes de settle da attempt e release do lease. A conversa ativa do renderer agora é reportada por IPC validado ao `ReviewRunCaptureRegistry`; o owner registra `conversation_switched`/`conversation_resumed` com conversa anterior/nova e não para a captura. A espinha produtiva `ReviewRunBrowserRunner` já consome uma ReviewRun admitida/running no ledger real: cria uma tab browser real, a torna visível como setup do alvo antes da captura, inicia o coordenador/lease antes da primeira mutação de página, executa passos explícitos (`navigate`, `hide`, `show`, checkpoints) e só avança o lifecycle para collection depois da finalização/importação. Isso continua sem runner REV-008 completo, sem adapter finalizador produtivo ligado, sem probe executado, sem vídeo real executado e sem evidência/homologação.

## Implementação mínima subsequente

1. ligar o adapter real de finalização/encoding à espinha `ReviewRunBrowserRunner`;
2. usar essa espinha no primeiro probe produtivo, nunca em um harness que conte como prova;
3. somente depois executar os cenários Linux x64 e validar independentemente com o validador de evidência.

## Estado de honestidade

Mesmo com coordenador, importação, wiring factual de conversa, invariante single-window e espinha `ReviewRunBrowserRunner` implementados, esta fatia não completa REV-008, não executa probe, não produz vídeo/trace/screenshot/evidencePackage real e não resolve sozinha a ausência de prova. Ela existe para estabelecer o caminho produtivo ledger→lease/captura→browser→finalização/importação sem integração falsa no review legado ou prova de harness rotulada como produtiva.
