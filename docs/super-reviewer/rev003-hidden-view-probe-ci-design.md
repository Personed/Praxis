# REV-003 hidden-view — design do workflow de execução em CI Linux x64

Data: 2026-12-06. Estado: `workflow_implemented_entrypoint_implemented_provisioning_missing_not_executed_not_evidence`. Este documento define o contrato de execução do probe hidden-view real em CI Linux x64. Ele não implementa workflow, não executa probe, não produz evidência e não altera READY/homologação.

## Escopo de plataforma decidido pelo owner

A homologação final REV-003 é **scoped to Linux x64 by owner decision; multiplatform documented out of scope**. Windows upstream first-run e insuficiência de macOS hosted permanecem dívidas documentadas; expansão multiplataforma futura exige prova nova em perfil completo.

## Forma de execução

O workflow candidato `.github/workflows/rev003-hidden-view-probe.yml` começa somente como `workflow_dispatch` com autorização textual explícita `RUN_REV003_HIDDEN_VIEW_PROBE`. Nenhuma execução agendada é permitida antes de um passe inicial real e da revisão adversarial correspondente. Permissões ficam limitadas a leitura de conteúdo/actions; artefatos são publicados como artifacts do workflow, nunca por push direto em main.

## Precondições obrigatórias

1. pacote Tauri Linux x64 real instalado/executável;
2. RuntimeManager Kiri produtivo com readiness/lease da operação consumidora;
3. `reviewRunBrowserDriver` produtivo usando `ReviewRunBrowserRunner` e os seis `scenarioPlan`s canônicos;
4. display server com semântica real de janela;
5. ffmpeg/ffprobe host-side para validação independente;
6. root de exportação local contido, com bytes medidos no momento da execução;
7. exportação de diagnósticos RuntimeManager/proveniência da review.

Se a infraestrutura necessária não puder ser criada, a execução é `infrastructure_inconclusive`, nunca `proof_failed` nem passe.

## Display e induzibilidade factual

CI usa Xvfb com Openbox real ou compositor aninhado somente se a janela Tauri real responder factualmente a minimize/hide/show e os observáveis independentes confirmarem essas transições. Browser headless sozinho não satisfaz os estados de janela. Antes de cada cenário, o gate de induzibilidade verifica que o controle factual existe; durante o cenário, a transição precisa ser confirmada por observável independente correlacionado à mesma `reviewRunId`/`captureSessionId`.

- estado não induzível ou não confirmado: `infrastructure_inconclusive`;
- estado induzido/confirmado, mas captura/artefato/bytes/metadados/marcador inválidos: `proof_failed`;
- validação completa dos seis estados e controles negativos: `proof_pass` de cenário/evidência, ainda não homologação.

## Execução e artefatos brutos

A ordem operacional é: build/install do pacote → launch com envs probe-only e correlação CI → boot dos serviços normais → provisionamento produtivo escreve o manifest → preflight factual de display antes da matriz → entrypoint/composer valida e executa → exportação de brutos → validação canônica. A adaptação do workflow somente conecta essa ordem; ela não implementa as dependências produtivas.


A ordem por cenário é fixa: iniciar captura owner-separated, checkpoint `beforeHidden`, induzir transição factual hidden, checkpoint `duringHidden`, restauração factual visible, checkpoint `afterHidden`, finalizar artefatos antes de remover recursos. A matriz negativa continua obrigatória: fechar tab, fechar workspace, cancelar run, concluir run e remover container/recurso. Remoção forçada nunca é prova finalizada.

Os artefatos brutos são enviados independentemente do resultado: diretórios de captura, vídeos finalizados, screenshots, traces CDP/browser, event logs, manifests, diagnósticos RuntimeManager, proveniência da review, diagnósticos de driver/window/display e artefatos dos controles negativos. O documento final montado só é incluído quando o validador canônico aceita o conjunto.

## Interface probe-only do pacote

O workflow ativa o pacote com `MODUS_REV003_HIDDEN_VIEW_PROBE=1` e fornece `MODUS_REV003_HIDDEN_VIEW_PROBE_RESULT`/`MODUS_REV003_HIDDEN_VIEW_PROBE_ARTIFACT_ROOT`/`MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE`; o path de proveniência é apenas o destino contratual que o provisionamento produtivo precisa escrever, nunca um manifest fabricado pelo shell CI. `GITHUB_RUN_ID`/`GITHUB_RUN_ATTEMPT` são encaminhados somente para `externalCorrelation` não-produtiva. O resultado terminal precisa ser `rev003-hidden-view-ci-probe-result`, escrito somente depois de `proof_pass`, `proof_failed` ou `infrastructure_inconclusive` ser determinado. `runId`/`attemptId` produtivos não existem no top-level: a correlação operacional do workflow fica em `externalCorrelation` como `ci-${GITHUB_RUN_ID}`/`ci-${GITHUB_RUN_ATTEMPT}`, explicitamente não-produtiva e nunca fonte de verdade de proveniência. Em `proof_pass`, `scenarioFacts` precisa conter um fato independente por cenário (`hiddenState`, `runId`, `attemptId`, `captureSessionId`) para os seis estados, corroborado contra o documento de evidência validado. Um `proof_pass` também precisa referenciar runtime diagnostics, proveniência da review, diagnósticos driver/window/display, artefato factual `display-inducibility-preflight.json` e artefatos dos controles negativos; o workflow verifica a existência desses artefatos brutos antes da validação canônica. Ausência de resultado é infra-inconclusive honesta. A fronteira de ativação/resultado probe-only e o composer estão implementados no pacote, mas o provisionamento vivo de proveniência, o executor factual de negative controls, a implementação de preflight e o boot ordering necessário ainda são dependências produtivas. O workflow permanece estruturalmente fail-closed até essas dependências existirem e nunca conta ausência/incapacidade como passe.

## Gate de validação

O assembler deve validar o objeto final antes de escrevê-lo; depois da escrita, o workflow invoca `validate-rev003-hidden-view-evidence.mjs --root` como verificação canônica pós-escrita. O gate exige consistência bytes↔metadados, hashes medidos no destino copiado, duração `ffprobe` independente, decodificação independente do marcador `hidden-view-rgba-v1`, cobertura dos seis estados e matriz negativa medida. A tripartição é enforced na execução e no empacotamento.

## Limite de claim

Mesmo um passe completo é inicialmente evidência Linux x64 de probe hidden-view, `not_homologated`. Não é READY produto-wide, suporte multiplataforma, estabilidade temporal ou homologação REV-003. Qualquer reflexão em scoreboard/documentação ocorre somente por PR normal exact-SHA; push direto e auto-certificação são proibidos.


## Preflight e correlação CI

Antes da matriz de seis cenários, a boundary produtiva precisa produzir `display-inducibility-preflight.json` a partir de exercício factual de minimize/restore/hide/show confirmado pelo estado nativo via reverse-RPC. O workflow valida esse artefato com `validate-rev003-hidden-view-display-preflight.mjs` antes da validação canônica. Falha ou ausência desse gate é `infrastructure_inconclusive` antes de qualquer cenário; asserção textual nunca substitui o exercício. Em GitHub Actions, `GITHUB_RUN_ID` e `GITHUB_RUN_ATTEMPT` precisam ser propagados ao pacote somente como correlação externa não-produtiva; fallback `ci-local` é proibido nesse contexto e essa correlação nunca é fonte de verdade de proveniência.


## Dependências produtivas explícitas

A adaptação do workflow é autoração probe-side, não implementação produtiva. O passe inicial continua bloqueado até produção mergear: provisionamento vivo de proveniência/manifest, executor factual de negative controls, implementação do preflight dentro da boundary probe-only e boot ordering que garanta boot de serviços antes do provisionamento e preflight antes da matriz. Nenhum workaround shell/SQL/textual pode substituir essas peças.
