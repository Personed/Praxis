# REV-003 — design do probe de convergência consumidor

Data: 2026-12-06. Estado: `design_contract_not_implemented_not_evidence`. Escopo obrigatório: **scoped to Linux x64 by owner decision; multiplatform documented out of scope**. Windows/macOS permanecem dívidas documentadas; expansão futura exige prova nova em perfil completo.

## Fronteira

Este documento acompanha `rev003-consumer-convergence-probe-execution-contract.json`. É contrato/design probe-side para implementação posterior; não executa probe, não implementa produção, não produz evidência e não altera READY/homologação.

## Decisões vinculantes

1. A boundary é própria e separada da hidden-view: ativação, result path e artifact root usam envs específicos `MODUS_REV003_CONSUMER_PROBE*`, encaminhados explicitamente pelo Tauri. Fora do modo probe a entrada é inerte.
2. `product_ipc` exige transporte real host/renderer→sidecar: WebSocket/RPC dispatch usado pelo renderer ou comando Tauri produtivo encaminhado ao sidecar. Self-call interno do sidecar nunca conta como evidência de superfície de produto. Chamada direta a `startAgentReview`, SQL direto ou escrita em store são proibidos.
3. O positivo exige pacote Tauri Linux x64 real, HOME/user-data isolados, reverse-RPC real RuntimeManager, banco produtivo real, workspace git real com diff controlado e modelo controlado determinístico configurado por superfície normal do produto. O modelo controlado só remove variabilidade externa; não é evidência de qualidade de modelo e não pode mockar RuntimeManager, IPC ou proveniência.
4. O review deve ser iniciado pela superfície real do produto. RuntimeManager readiness/lease precisa preceder o review; operação ready deve estar em `verify_capabilities`, com eventos duráveis, exportação diagnóstica real, proveniência canônica persistida/correlacionada e release de lease observado.
5. A matriz negativa exige mecanismos factuais. Artefato textual declarando falha nunca substitui indução real. `preparation_stall` exige stall NÃO-terminal bounded induzível (janela ancorada no consumo factual do hook, journal `preparation.stall_induced` no SQLite durável do runtime), não espera natural de 60min; mede comportamento-durante-stall e cleanup pós-terminal — o firing do timeout produtivo é coberto por verificação estática, nunca por redução do wait. Crash/restart preserva user-data real e observa reconciliação. Controle não induzível é `infrastructure_inconclusive` e a lacuna vira dependência produtiva explícita.
6. A classificação é tripartite: `proof_pass` somente com positivo completo e todos os controles; `proof_failed` quando a cadeia consumidora executou e violou invariante; `infrastructure_inconclusive` para ambiente/indução/proveniência factual indisponível, nunca conta como prova e quebra consecutividade temporal.
7. CI/observação fica em `externalCorrelation` explicitamente não-produtiva. Identidade CI nunca é proveniência; identidade produtiva top-level é proibida. Workflow manual exige autorização explícita, exporta brutos antes da validação e nunca faz push direto nem self-certification.

## Dependências produtivas explícitas

- configuração de modelo controlado determinístico por superfície normal do produto;
- trigger `product_ipc` atravessando transporte real host/renderer→sidecar;
- indutor factual de `preparation_blocked`;
- mecanismo factual de stall não-terminal bounded para `preparation_stall`;
- harness de crash/restart preservando user-data real e expondo reconciliação.

## Anti-inflação

Mesmo implementado, o probe é apenas mecanismo. Nenhum claim de execução, convergência consumidor, workload-in-runtime, estabilidade temporal, suporte multiplataforma ou homologação REV-003 é válido até execução real completa passar na validação canônica e revisões exigidas.
