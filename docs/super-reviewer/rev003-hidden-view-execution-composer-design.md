# REV-003 — design do execution composer hidden-view

Data: 2026-12-06. Estado: `implemented_probe_only_not_executed_not_evidence`. Escopo obrigatório: **scoped to Linux x64 by owner decision; multiplatform documented out of scope**. Windows/macOS continuam dívidas documentadas; expansão futura exige prova nova em perfil completo.

## Fronteira

Este documento acompanha `rev003-hidden-view-execution-composer-contract.json`. A implementação probe-only existe como mecanismo compositor produtivo, mas não executou probe real, não produz evidência e não altera READY/homologação.

## Decisões exigidas

1. O composer integra a boundary probe-only introduzida pela #1083 sem contornar seus envs contratuais. Ativação, result path e artifact root vêm do canal probe-only; fixture vem do loopback empacotado.
2. Cada input de execução é um fato produtivo verificável: `scope` de ReviewRun real admitted/running no ledger, `attemptId` de tentativa real criado pela cadeia produtiva de execução, artifact/capture roots reais e contidos, input real de RuntimeManager com lease, janela real+virtual, conversas reais e `initialBounds` medidos da superfície real. `MODUS_REV003_HIDDEN_VIEW_PROBE_PROVENANCE` é parte da boundary, mas a presença do arquivo nunca autoriza execução: o manifest precisa referenciar o mesmo `scope` e ser validado contra stores vivos do produto; manifest stale, sem correspondência ou não suportado é `infrastructure_inconclusive`. A matriz tem cardinalidade de seis execuções: cada cenário exige escopo factual independente e ReviewRun admitted/running própria, porque o runner produtivo settle/finaliza a lifecycle da run em cada cenário; reutilizar ReviewRun settled ou repetir escopo entre cenários é proibido. Se a attempt for iniciada antes da captura e uma falha posterior impedir `coordinator.begin`, o composer precisa liquidar essa attempt como falha pela cadeia produtiva antes de classificar a execução como inconclusive.
3. Nenhum input pode ser fabricado. SQL direto, IDs aleatórios/placeholders, sessão/run/modelo sintético apresentado como seleção do usuário, bounds assumidos, runtime input fictício ou proveniência não verificável tornam o resultado `infrastructure_inconclusive` antes da execução.
4. A composição usa `createReviewRunHiddenViewScenarioDriver` → `ReviewRunBrowserRunner` produtivo → orquestração canônica dos seis estados. `executionForScenario` é resolvido imediatamente antes de cada cenário; reutilizar execução estática ou tentativa já settled é inválido. A identidade `runId`/`attemptId` é por cenário e precisa ser devolvida pelo driver a partir dos fatos de execução daquele cenário; o empacotamento probe-side deve corroborar esse par contra o `production-manifest.json` do raw export produtivo antes de codificar artefatos. Correlação externa de CI/observação, quando presente, fica em `externalCorrelation` explicitamente não-produtiva e nunca é fonte de verdade de proveniência.
5. Captura começa antes da primeira mutação da página. Artifact/capture roots permanecem contidos no root probe solicitado; referências de artefato seguem a regra root-relative e escape invalida resultado.
6. A matriz negativa precisa ser medida. Empacotamento, assembler e validador canônicos são obrigatórios. `proof_failed`/`infrastructure_inconclusive` do driver são preservados; falha não classificada do composer é infra-inconclusive.
7. Cleanup restaura janela/conversa, fecha tabs probe e libera lease em best effort sem reescrever fatos. Cleanup antes da confirmação é infra-inconclusive; depois de confirmação é proof_failed quando invalida artefatos.

## Anti-inflação

Mesmo implementado, o composer é apenas mecanismo. Nenhum claim de execução, evidência, estabilidade temporal, convergência consumidor-final, suporte multiplataforma ou homologação REV-003 é válido até execução real completa passar na validação canônica e revisões exigidas.

## Implementação

A implementação valida o manifest contra stores vivos antes de qualquer mutação, compara `initialBounds` com os bounds medidos expostos pela `virtualWindow` no momento da composição e verifica o input RuntimeManager por uma lease factual de readiness na bridge viva, cancelada com confirmação antes dos cenários. A matriz negativa só é aceita quando cada controle obrigatório traz corroboração durable do capture owner produtivo (`manifest.json` + `events.jsonl`) para o mesmo `reviewRunId`/`captureSessionId`, stop reason e finalização; entrada sem essa corroboração é `infrastructure_inconclusive`, e o artefato de suporte nunca marca `measured:true` por mera cópia do manifest. O composer resolve fatos independentes imediatamente antes de cada cenário, exige retorno factual `runId`/`attemptId`/`captureSessionId` do driver correspondente ao cenário validado, passa somente correlação externa explicitamente não-produtiva ao orquestrador canônico e exporta artefatos brutos de suporte. Nenhuma execução real foi feita nesta fatia.
