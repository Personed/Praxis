# REV-003 — design da entrada probe-only hidden-view no pacote

Data: 2026-12-06. Estado: `design_contract_not_implemented_not_evidence`. Escopo obrigatório: **scoped to Linux x64 by owner decision; multiplatform documented out of scope**. Windows upstream first-run e insuficiência de hosted runner macOS continuam dívidas documentadas; expansão futura exige prova nova em perfil completo.

## Contrato executável

O contrato estrutural está em [`rev003-hidden-view-probe-entrypoint-contract.json`](rev003-hidden-view-probe-entrypoint-contract.json) e é validado por `apps/desktop/scripts/validate-rev003-hidden-view-probe-entrypoint-contract.mjs`. Ele é design/contrato, não implementação, execução, evidência ou homologação.

## Decisões de fronteira

1. A ativação `MODUS_REV003_HIDDEN_VIEW_PROBE=1` deve acontecer no sidecar somente depois de RPC, banco, IPC, virtual window e monitor nativo estarem prontos. Os três envs probe-only devem ser passados explicitamente pelo spawn do sidecar para que a ativação seja auditável, não apenas herdada por acidente.
2. O pacote não pode depender de checkout de desenvolvimento. Ou a composição probe-only é compilada no bundle do sidecar, ou os artefatos canônicos necessários são empacotados como recurso explícito. A fixture `apps/desktop/rev003-hidden-view-fixture` também precisa ser empacotada ou servida pelo produto.
3. A execução usa `createReviewRunHiddenViewDriver` → `ReviewRunBrowserRunner` → orquestração canônica dos seis estados. Captura continua ReviewRun/RuntimeManager-owned; visual view é só consumidor.
4. A ReviewRun precisa de proveniência real: workspace, conversa primária, conversa alternativa factual, agent session/run/message e admissão via `ReviewLedgerStore`. Chegar a `running` exige transições reais do ledger. IDs aleatórios, placeholders ou SQL direto para fingir origem são proibidos.
5. REV-003 não exige workload-do-agente dentro do runtime. Se a implementação usar uma probe-origin persistente sem workload, isso precisa estar rotulado exatamente assim; nunca pode ser apresentado como workload de usuário.
6. O outcome terminal precisa preservar `proof_failed`/`infrastructure_inconclusive` do driver. Qualquer falha não classificada do entrypoint é infra-inconclusive. Resultado é escrito atomicamente por arquivo temporário + rename somente após outcome terminal.
7. `proof_pass` exige evidência canônica e artefatos brutos de suporte: runtime diagnostics, review provenance, driver/window/display diagnostics e negative controls. Ausência deles impede passe no workflow. Referências relativas são interpretadas a partir de `rawArtifactRoot`; referência absoluta ou relativa que escape desse root invalida o resultado.
8. Cleanup restaura janela/conversa, fecha tabs e libera lease em best effort sem reescrever a classificação factual. Cleanup que invalida artefato depois de transição confirmada é proof_failed; antes da confirmação é infra-inconclusive.

## Anti-inflação

Mesmo depois de implementada, esta entrada é apenas mecanismo probe-only. Não é execução do workflow, evidência, estabilidade temporal, convergência consumidor-final, suporte multiplataforma ou homologação REV-003. Nenhum claim é válido até execução real completa passar na validação canônica e nas revisões exigidas.
