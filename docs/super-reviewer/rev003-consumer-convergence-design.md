# REV-003 consumer convergence — design do consumidor produto-final

Data: 2026-12-06. Estado: `design_only_not_implemented_no_consumer_evidence`. Este documento não implementa produção, não executa probe e não produz evidência. Ele registra a fronteira aprovada de claim antes das microfatias de implementação/prova.

## Fronteira de claim

Convergência consumidor-final REV-003 significa consumo real do RuntimeManager pelo produto — pacote Tauri/sidecar usando readiness e leases por reverse-RPC com proveniência auditável. Não significa executar a workload do agente dentro do runtime/container Kiri. Essa segunda questão é arquitetural separada, ligada à linhagem REV-001/REV-002, e fica fora da homologação REV-003. Nenhuma das duas direções pode ser inferida silenciosamente.

## Fatos de partida verificados

- a prova produtiva RuntimeManager executa o worker real de preparação e a evidência browser/mídia REV-003, mas não executa o aplicativo Tauri/sidecar nem o caminho IPC/UI;
- o produto já contém boundary reverse-RPC e consumidor TypeScript de readiness/leases, mas a prova desse caminho ainda é unitária/mockada;
- após readiness, a revisão atual executa localmente no consumidor do produto; isso não invalida a fronteira aprovada, porque REV-003 aqui é captura browser/mídia e consumo de runtime, não sandboxing de agente;
- ainda não há evidência executada de pacote Tauri real consumindo RuntimeManager por reverse-RPC durante uma review.

## Política de falha

Falha de preparação/bridge/proveniência deve falhar fechado com diagnóstico. Não pode existir fallback silencioso para execução local. Qualquer análise heurística local apresentada nesse caminho precisa ser rotulada `local-analysis-not-review` e nunca pode ser contabilizada como resultado de review nem como evidência de convergência.

## Proveniência mínima auditável

Toda evidência positiva precisa correlacionar `reviewId`, `consumerId`, `operationId`, `artifactVersion`, `artifactDigest`, `manifestSelected`, referências de eventos/diagnósticos do RuntimeManager e outcome de cancelamento/release do lease. Essa correlação precisa ser durável e legível pelo ledger/artefatos, não apenas implícita em logs transitórios.

## Prova positiva mínima

A primeira prova precisa executar em Linux x64 com pacote Tauri real, reverse-RPC real, início de review pelo caminho IPC/UI do produto e modelo controlado/determinístico. O passe exige preparação `ready` antes da review, ausência de fallback local silencioso, proveniência persistida e correlação auditável. Saída controlada de modelo não é evidência de qualidade de modelo produtivo.

## Matriz negativa mínima

A matriz precisa cobrir bridge indisponível, payload runtime malformado, preparação bloqueada, cancelamento do consumidor, crash/restart de processo, timeout de preparação e observação de release do lease. Falha de infraestrutura não é passe nem refutação funcional da review; é classificação separada e fail-closed.

## Escopo de claims

Mesmo um passe inicial será evidência Linux x64 do consumo produto-final do RuntimeManager em uma revisão controlada. Não será READY produto-wide, suporte multiplataforma, homologação REV-003, homologação de consumidor final temporal, nem evidência de workload de agente sandboxed no runtime.
