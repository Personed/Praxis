# REV-003 — design da entrada probe-only hidden-view no pacote

Data: 2026-12-06. Estado: `activation_boundary_implemented_execution_composer_missing_not_evidence`. Escopo obrigatório: **scoped to Linux x64 by owner decision; multiplatform documented out of scope**. Windows upstream first-run e insuficiência de hosted runner macOS continuam dívidas documentadas; expansão futura exige prova nova em perfil completo.

## Contrato executável

O contrato estrutural está em [`rev003-hidden-view-probe-entrypoint-contract.json`](rev003-hidden-view-probe-entrypoint-contract.json) e é validado por `apps/desktop/scripts/validate-rev003-hidden-view-probe-entrypoint-contract.mjs`. Ele permanece contrato/design até a composição completa existir; não é execução, evidência ou homologação.

## Decisões de fronteira

1. A ativação `MODUS_REV003_HIDDEN_VIEW_PROBE=1` acontece no sidecar somente depois de RPC, banco, IPC, virtual window e monitor nativo estarem prontos. O processo Tauri encaminha explicitamente apenas as variáveis probe-only documentadas para o sidecar; fora desse modo a fronteira é inerte e o fluxo produtivo normal não é alterado.
2. O pacote não depende de checkout de desenvolvimento. `apps/desktop/rev003-hidden-view-fixture` é recurso empacotado e, em modo probe, o sidecar serve somente `index.html`/`marker-renderer.js` em loopback efêmero `127.0.0.1`, sem scripts `.mjs` soltos.
3. A execução real deve usar `createReviewRunHiddenViewScenarioDriver`/`createReviewRunHiddenViewDriver` → `ReviewRunBrowserRunner` → orquestração canônica compilada dos seis estados. Captura continua ReviewRun/RuntimeManager-owned; visual view é só consumidor.
4. A ReviewRun precisa de proveniência real: workspace, conversa primária, conversa alternativa factual, agent session/run/message e admissão via `ReviewLedgerStore`. Chegar a `running` exige transições reais do ledger (`snapshot_persisted` + `environment_ready`). IDs aleatórios, placeholders, SQL direto ou sessão/run/modelo sintético apresentado como seleção do usuário são proibidos.
5. REV-003 não exige workload-do-agente dentro do runtime. Se a implementação usar uma probe-origin persistente sem workload, isso precisa estar rotulado exatamente assim; nunca pode ser apresentado como workload de usuário.
6. O outcome terminal preserva `proof_failed`/`infrastructure_inconclusive` do driver. Qualquer falha não classificada do entrypoint é infra-inconclusive. Resultado é escrito atomicamente por arquivo temporário + rename somente após outcome terminal. Sem result path não há canal contratual; ausência de resultado é infra-inconclusive pelo workflow.
7. `proof_pass` exige evidência canônica, `scenarioFacts` independente para cada um dos seis cenários e artefatos brutos de suporte: runtime diagnostics, review provenance, driver/window/display diagnostics e negative controls medidos. A identidade externa de CI fica isolada em `externalCorrelation` não-produtiva; top-level `runId`/`attemptId` e `reviewRunId`/`captureSessionId` singulares são proibidos. Ausência deles impede passe no workflow. Referências relativas são interpretadas a partir de `rawArtifactRoot`; referência absoluta ou relativa que escape desse root invalida o resultado.
8. Cleanup restaura janela/conversa, fecha tabs e libera lease em best effort sem reescrever a classificação factual. Cleanup que invalida artefato depois de transição confirmada é proof_failed; antes da confirmação é infra-inconclusive.

## Implementação atual

A fronteira implementada exporta diagnósticos brutos medidos quando o artifact root existe: runtime diagnostics, driver/window/display diagnostics e um artefato honesto de controles negativos `not_measured`. Se `MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE` apontar para export externo factual, ele é copiado para o pacote bruto, mas sua presença não autoriza execução sem validação/admissão real nos stores produtivos.

## Lacuna atual

A composição completa do execution composer — validação da proveniência real, criação/seleção das execuções por cenário, driver produtivo, orquestrador TS compilado, matriz negativa medida e cleanup completo — ainda não está implementada. Por isso `productiveProbeEntrypointCurrentlyImplemented` permanece `false` no contrato do workflow e nenhum `proof_pass` é possível. A alteração da flag exigirá PR consciente quando a composição real existir.

## Anti-inflação

Mesmo depois de implementada, esta entrada é apenas mecanismo probe-only. Não é execução do workflow, evidência, estabilidade temporal, convergência consumidor-final, suporte multiplataforma ou homologação REV-003. Nenhum claim é válido até execução real completa passar na validação canônica e nas revisões exigidas.
