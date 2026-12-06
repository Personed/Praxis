# REV-003 — design do execution composer hidden-view

Data: 2026-12-06. Estado: `design_contract_not_implemented_not_evidence`. Escopo obrigatório: **scoped to Linux x64 by owner decision; multiplatform documented out of scope**. Windows/macOS continuam dívidas documentadas; expansão futura exige prova nova em perfil completo.

## Fronteira

Este documento acompanha `rev003-hidden-view-execution-composer-contract.json`. É contrato/design probe-side para a próxima implementação produtiva; não executa probe, não altera produção nesta fatia, não produz evidência e não altera READY/homologação.

## Decisões exigidas

1. O composer integra a boundary probe-only introduzida pela #1083 sem contornar seus envs contratuais. Ativação, result path e artifact root vêm do canal probe-only; fixture vem do loopback empacotado.
2. Cada input de execução é um fato produtivo verificável: `scope` de ReviewRun real admitted/running no ledger, `attemptId` de tentativa real, artifact/capture roots reais e contidos, input real de RuntimeManager com lease, janela real+virtual, conversas reais e `initialBounds` medidos da superfície real. `MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE` é parte da boundary, mas a presença do arquivo nunca autoriza execução: o manifest precisa referenciar o mesmo `scope` e ser validado contra stores vivos do produto; manifest stale, sem correspondência ou não suportado é `infrastructure_inconclusive`.
3. Nenhum input pode ser fabricado. SQL direto, IDs aleatórios/placeholders, sessão/run/modelo sintético apresentado como seleção do usuário, bounds assumidos, runtime input fictício ou proveniência não verificável tornam o resultado `infrastructure_inconclusive` antes da execução.
4. A composição usa `createReviewRunHiddenViewScenarioDriver` → `ReviewRunBrowserRunner` produtivo → orquestração canônica dos seis estados. `executionForScenario` é resolvido imediatamente antes de cada cenário; reutilizar execução estática ou tentativa já settled é inválido.
5. Captura começa antes da primeira mutação da página. Artifact/capture roots permanecem contidos no root probe solicitado; referências de artefato seguem a regra root-relative e escape invalida resultado.
6. A matriz negativa precisa ser medida. Empacotamento, assembler e validador canônicos são obrigatórios. `proof_failed`/`infrastructure_inconclusive` do driver são preservados; falha não classificada do composer é infra-inconclusive.
7. Cleanup restaura janela/conversa, fecha tabs probe e libera lease em best effort sem reescrever fatos. Cleanup antes da confirmação é infra-inconclusive; depois de confirmação é proof_failed quando invalida artefatos.

## Anti-inflação

Mesmo implementado, o composer é apenas mecanismo. Nenhum claim de execução, evidência, estabilidade temporal, convergência consumidor-final, suporte multiplataforma ou homologação REV-003 é válido até execução real completa passar na validação canônica e revisões exigidas.
