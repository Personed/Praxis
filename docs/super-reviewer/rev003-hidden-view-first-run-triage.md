# REV-003 hidden-view — roteiro de triagem do primeiro run real

## Seleção da conversa antes da medição

A execução `47843583080` em `735b7619` criou a aba de medição no pacote Tauri Linux x64. O diagnóstico registrou 3.032 ms de espera sem bounds. O painel do browser depende de uma conversa ativa. A preparação do probe solicita o foco da conversa principal pelo canal usado pelo aplicativo e aguarda o relatório dessa sessão pelo renderer antes de criar a aba de medição. Se a preparação falhar, o resultado terminal registra a causa e mantém `infrastructure_inconclusive`. [Execução em pacote Tauri](https://github.com/Personed/Praxis/actions/runs/47843583080)

O candidato `cceea3d3` chegou aos controles negativos. O workflow registrou `infrastructure_inconclusive`. O upload completo foi recusado por `:` no diretório de um controle, portanto a razão detalhada desse resultado ficou indisponível. Os IDs usados nos caminhos das novas capturas usam hífens. Se o upload completo falhar, o workflow guarda separadamente o resultado terminal e os logs de diagnóstico sob o sufixo `-diagnostics`. [Execução do candidato](https://github.com/Personed/Praxis/actions/runs/47851111231)

Cada controle ativa a própria conversa e aguarda a confirmação do workspace antes de criar e engajar a aba pelo fluxo normal do browser. O probe ainda exige um frame registrado e confirma a parada real de cada controle. A conversa principal é restaurada antes dos cenários positivos.

Data: 2026-12-06. Este roteiro operacional não altera contratos, não executa probe e não cria evidência. Ele define como ler o primeiro `workflow_dispatch` real sem transformar infraestrutura em prova nem prova em READY/homologação.

## Entrada obrigatória

1. Confirme o SHA exato do run e o input `RUN_REV003_HIDDEN_VIEW_PROBE` no workflow_dispatch.
2. Baixe o artifact `rev003-hidden-view-probe-<run_id>-<attempt>`.
3. Leia primeiro `hidden-view-probe/hidden-view-ci-probe-result.json`.
4. Leia `hidden-view-probe/diagnostics/packaged-app.log` sempre que o resultado estiver ausente, incompleto ou inconclusivo.
5. Nunca classifique pelo status verde/vermelho do job, pela existência de arquivos ou por texto de log isolado. A classificação vem do outcome terminal correlacionado aos artefatos medidos.

## Se `proofOutcome=proof_pass`

Leitura mínima:

1. `proofOutcome`, `externalCorrelation`, `evidenceDocumentPath`, `scenarioFacts` e `supportingArtifacts` no resultado terminal.
2. `raw/rev003-hidden-view-evidence.json` validado pelo workflow.
3. `raw/supporting/display-inducibility-preflight.json`.
4. `raw/supporting/review-provenance.json`.
5. `raw/supporting/driver-window-display-diagnostics.json`.
6. `raw/supporting/negative-controls.json` e artefatos de capture owner referenciados.
7. `raw/supporting/runtime-diagnostics/index.json` e exports por operação.
8. Manifests/eventos/vídeos/screenshots/traces sob `raw/captures/` e `raw/traces/`.
9. Snapshots canônicos sob `raw/canonical-snapshots/` quando referenciados pelo manifest/proveniência.

Classificação:

- É apenas **um passe real Linux x64 do probe hidden-view** naquele SHA/run.
- Não é READY, não é homologação REV-003, não é estabilidade temporal, não é suporte multiplataforma.
- Não habilita publicação de scoreboard ou claim até a política temporal/exata exigida ser cumprida.

## Se `proofOutcome=proof_failed`

Leitura mínima:

1. `inconclusiveOrFailureReason` no resultado terminal.
2. `raw/rev003-hidden-view-evidence.json`, quando presente.
3. O cenário indicado pela razão: manifest da captura, `events.jsonl`, vídeo finalizado, screenshot `afterHidden` e trace CDP/browser correspondentes.
4. `raw/supporting/negative-controls.json` para verificar se a falha é específica do cenário positivo ou se a matriz negativa também violou invariantes.
5. `raw/supporting/display-inducibility-preflight.json` para confirmar que a induzibilidade foi estabelecida antes da matriz; se não foi, reclassifique a hipótese como infraestrutura antes de investigar produto.
6. `raw/supporting/runtime-diagnostics/index.json` para fatos de readiness/lease/ownership da operação RuntimeManager.

Classificação:

- `proof_failed` é falha de prova do produto/cadeia produtiva, não simples instabilidade de CI.
- Corrija a causa produtiva em PR normal antes de novo dispatch.
- Não converta em inconclusivo só porque a falha é inconveniente; também não trate ausência de artefatos exigidos como falha de produto sem antes descartar falha de exportação/infraestrutura.

## Se `proofOutcome=infrastructure_inconclusive`

Leitura mínima:

1. `inconclusiveOrFailureReason` no resultado terminal.
2. `hidden-view-probe/diagnostics/packaged-app.log` para boot do pacote/sidecar.
3. `hidden-view-probe/home/openbox.log` e a saída do step de execução para Xvfb/Openbox/xprop.
4. `raw/supporting/display-inducibility-preflight.json`, se existir.
5. `raw/rev003-hidden-view-provenance.json`, se existir, e `raw/supporting/review-provenance.json`, se existir.
6. `raw/supporting/runtime-diagnostics/index.json`, se existir.
7. `raw/canonical-snapshots/` para saber se provisioning chegou a publicar/validar snapshots.

Classificação por balde:

- **pacote/boot**: `.deb` ausente, `/usr/bin/modus` ausente, sidecar não sobe, RPC readiness ausente.
- **display/windowing**: Xvfb/Openbox/EWMH/xprop/induzibilidade não confirmados factualmente.
- **provisioning/proveniência**: workspace/contenção git, admissão, snapshots, live-store validation ou manifest ausente/inválido.
- **RuntimeManager**: readiness, lease, ownership, cancelamento ou export de diagnósticos não confirmados.
- **exportação/artefato**: arquivo exigido ausente, escape de contenção, hash/bytes inconsistentes ou upload incompleto.
- **workflow/harness**: timeout, comando de infraestrutura ausente, resultado não emitido ou correlação CI inválida.

`infrastructure_inconclusive` nunca conta como prova e quebra contagem de passes consecutivos. Ele deve gerar correção da dependência objetiva antes de reexecução, não interpretação textual.

## Se o resultado terminal estiver ausente ou inválido

Trate como infraestrutura inconclusiva por construção, mesmo que algum artefato pareça completo. Leia `diagnostics/packaged-app.log`, o log do step `Execute hidden-view probe in packaged product` e a saída dos validadores. O workflow já deve falhar nesse caso; a triagem só precisa identificar o balde da dependência ausente.

## Correlação CI

Em GitHub Actions, `externalCorrelation.observationRunId` e `observationAttemptId` devem ser `ci-<GITHUB_RUN_ID>` e `ci-<GITHUB_RUN_ATTEMPT>`, marcados como `nonProductiveCorrelationOnly` e nunca como fonte de proveniência produtiva. `ci-local` em um run real do GitHub é sinal de forwarding/ambiente quebrado e pertence ao balde workflow/harness.

## Regra final de publicação

Nenhum outcome do primeiro run autoriza claims de READY, homologação, multiplataforma ou estabilidade temporal. Qualquer atualização de scoreboard/contrato exige PR exact-SHA própria e evidência validada, nunca edição textual baseada no log.
