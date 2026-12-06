# REV-003 — design da entrada probe-only hidden-view no pacote

Data: 2026-12-06. Estado: `implemented_probe_only_not_executed_not_evidence`. Estado: `execution_composer_implemented_ci_result_schema_reconciliation_pending_not_executed_not_evidence`. Escopo obrigatório: **scoped to Linux x64 by owner decision; multiplatform documented out of scope**. Windows upstream first-run e insuficiência de hosted runner macOS continuam dívidas documentadas; expansão futura exige prova nova em perfil completo.

## Contrato executável

O contrato estrutural está em [`rev003-hidden-view-probe-entrypoint-contract.json`](rev003-hidden-view-probe-entrypoint-contract.json) e é validado por `apps/desktop/scripts/validate-rev003-hidden-view-probe-entrypoint-contract.mjs`. Ele permanece contrato/design até a composição completa existir; não é execução, evidência ou homologação.

## Decisões de fronteira

1. A ativação `MODUS_REV003_HIDDEN_VIEW_PROBE=1` acontece no sidecar somente depois de RPC, banco, IPC, virtual window e monitor nativo estarem prontos. O processo Tauri encaminha explicitamente apenas as variáveis probe-only documentadas para o sidecar; fora desse modo a fronteira é inerte e o fluxo produtivo normal não é alterado.
2. O pacote não depende de checkout de desenvolvimento. `apps/desktop/rev003-hidden-view-fixture` é recurso empacotado e, em modo probe, o sidecar serve somente `index.html`/`marker-renderer.js` em loopback efêmero `127.0.0.1`, sem scripts `.mjs` soltos.
3. A execução real deve usar `createReviewRunHiddenViewScenarioDriver`/`createReviewRunHiddenViewDriver` → `ReviewRunBrowserRunner` → orquestração canônica compilada dos seis estados. Captura continua ReviewRun/RuntimeManager-owned; visual view é só consumidor.
4. A ReviewRun precisa de proveniência real: workspace, conversa primária, conversa alternativa factual, agent session/run/message e admissão via `ReviewLedgerStore`. Chegar a `running` exige transições reais do ledger (`snapshot_persisted` + `environment_ready`). IDs aleatórios, placeholders, SQL direto ou sessão/run/modelo sintético apresentado como seleção do usuário são proibidos. Quando o probe exigir seleção controlada, a categoria explícita é `origin-session-probe-controlled`; imitar `origin-session-user-selection` é proibido.
5. REV-003 não exige workload-do-agente dentro do runtime. Se a implementação usar uma probe-origin persistente sem workload, isso precisa estar rotulado exatamente assim; nunca pode ser apresentado como workload de usuário. Snapshots precisam resolver para artefatos canônicos persistidos, com hash medido dos bytes persistidos e validação antes da admissão; consistência textual do ID no ledger/manifest nunca é suficiente. O provisionamento precisa atravessar serviço de produto ou IPC de produto; fabricação pelo CI externo é proibida.
6. O outcome terminal preserva `proof_failed`/`infrastructure_inconclusive` do driver. Qualquer falha não classificada do entrypoint é infra-inconclusive. Resultado é escrito atomicamente por arquivo temporário + rename somente após outcome terminal. Sem result path não há canal contratual; ausência de resultado é infra-inconclusive pelo workflow.
7. `proof_pass` exige evidência canônica, `scenarioFacts` independente para cada um dos seis cenários e artefatos brutos de suporte: runtime diagnostics, review provenance, driver/window/display diagnostics e negative controls medidos. A identidade externa de CI fica isolada em `externalCorrelation` não-produtiva; top-level `runId`/`attemptId` e `reviewRunId`/`captureSessionId` singulares são proibidos. Ausência deles impede passe no workflow. Referências relativas são interpretadas a partir de `rawArtifactRoot`; referência absoluta ou relativa que escape desse root invalida o resultado.
8. Cleanup restaura janela/conversa, fecha tabs e libera lease em best effort sem reescrever a classificação factual. Cleanup que invalida artefato depois de transição confirmada é proof_failed; antes da confirmação é infra-inconclusive.

## Implementação atual

A fronteira probe-only está ligada ao execution composer: com ativação explícita, fixture loopback real, proveniência externa e janela virtual real, ela valida os fatos contra stores vivos e compõe a matriz pelo driver produtivo/orquestrador canônico. Sem esses fatos ela termina em `infrastructure_inconclusive`; presença do arquivo de proveniência nunca autoriza execução. A correlação `runId`/`attemptId` do resultado CI é externa/não-produtiva; a proveniência factual fica nos seis pares por cenário.

A medição de `initialBounds` não usa `virtualWindow.getBounds()` do shim: essa superfície é estática e circular. O provisionamento e o composer medem a superfície real do browser após layout criando uma tab measurement-only (`about:blank#rev003-layout-measurement`), aguardando o bounds report pós-layout que chega somente pelo IPC confiável do renderer, comparando exatamente com o fato provisionado e fechando a tab. A tab não executa workload; se o painel/surface do browser não estiver aberto e mensurável, o resultado é `infrastructure_inconclusive`, sem fallback. O runner repete a verificação na tab factual de cada cenário antes de `showTab`/captura. Essa espera explícita elimina dependência de boot ordering sobre serviços posteriores: RPC, banco, IPC e monitor nativo já estão prontos antes da ativação, e a ausência do renderer/layout vira falha honesta em vez de corrida.

O provisionamento factual existe como modo separado `MODUS_REV003_HIDDEN_VIEW_PROBE_PROVISION=1`, externo ao entrypoint e nunca concorrente com ele. Ele cria workspace real e cadeia `agent_sessions`/`agent_runs`/mensagem somente por portas produtivas, rotula explicitamente a probe-origin como sem workload, encerra factualmente o run de admissão sem executar modelo, materializa snapshot de fonte real, admite seis ReviewRuns independentes pelo `ReviewLedgerStore.admit` e aplica as transições factuais `admitted` → `snapshot_persisted` → `environment_ready` com `childSessionId` persistente por cenário. Antes de publicar o manifest atomicamente, o provisionamento revalida contra os stores vivos; controles negativos, contrato de parada, seleção de modelo/ambiente/política e bounds/runtime precisam vir medidos/externos ou a composição falha como `infrastructure_inconclusive`. O provisionamento não executa probe.

## Lacuna atual

A superfície de resultado CI reconciliada em main é respeitada pela fronteira: `externalCorrelation` usa somente identidade externa `ci-*`, top-level `runId`/`attemptId` são omitidos e `proof_pass` carrega `scenarioFacts` por cenário. Nenhum probe real foi executado; a implementação probe-only da boundary/composer existe, mas execução e evidência permanecem false.

## Análise pendente: snapshots canônicos

`sourceSnapshotId` já sai do materializador produtivo de conteúdo, mas o manifest ainda não prova existência/recuperabilidade canônica do diretório materializado; `contextSnapshotId` é digest factual do histórico capturado, mas ainda não é um artefato canônico persistido/recuperável. O contrato probe-side deve definir a superfície canônica antes de enforcement adicional; até lá nenhum claim de completude REV-005/REV-003 é válido.

## Anti-inflação

Mesmo depois de implementada, esta entrada é apenas mecanismo probe-only. Não é execução do workflow, evidência, estabilidade temporal, convergência consumidor-final, suporte multiplataforma ou homologação REV-003. Nenhum claim é válido até execução real completa passar na validação canônica e nas revisões exigidas.
