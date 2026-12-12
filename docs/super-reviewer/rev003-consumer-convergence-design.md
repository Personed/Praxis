# REV-003 consumer convergence — design do consumidor produto-final

Data: 2026-12-06. Estado factual em 2026-12-12: `no_productive_runtime_consumer_no_consumer_evidence`. Este documento registra a fronteira aprovada de claim; o schema de proveniência existe, mas não há consumo produtivo atual do RuntimeManager nem probe/evidência de convergência consumidor-final.

## Escopo de plataforma decidido pelo owner

A homologação final REV-003 é **scoped to Linux x64 by owner decision; multiplatform documented out of scope**. Isso não apaga as dívidas multiplataforma: Windows continua dependente de suporte upstream de first-run, macOS hosted permanece documentado como insuficiente e a cláusula anti-inflação continua ativa. Hidden-view proof execution, temporal stability N=5 e convergência consumidor-final continuam exigidos. Qualquer expansão multiplataforma futura exige prova nova em perfil completo.

## Fronteira de claim

Convergência consumidor-final REV-003 significa consumo real do RuntimeManager pelo produto — pacote Tauri/sidecar usando readiness e leases por reverse-RPC com proveniência auditável. Não significa executar a workload do agente dentro do runtime/container Kiri. Essa segunda questão é arquitetural separada, ligada à linhagem REV-001/REV-002, e fica fora da homologação REV-003. Nenhuma das duas direções pode ser inferida silenciosamente.

## Fatos de partida verificados

- a prova produtiva RuntimeManager executa o worker real de preparação e a evidência browser/mídia REV-003, mas não executa o aplicativo Tauri/sidecar nem o caminho IPC/UI;
- o produto já contém boundary reverse-RPC e consumidor TypeScript de readiness/leases, mas a prova desse caminho ainda é unitária/mockada;
- após readiness, a revisão atual executa localmente no consumidor do produto; isso não invalida a fronteira aprovada, porque REV-003 aqui é captura browser/mídia e consumo de runtime, não sandboxing de agente;
- ainda não há evidência executada de pacote Tauri real consumindo RuntimeManager por reverse-RPC durante uma review.

## Política de falha

Falha de preparação/bridge/proveniência deve falhar fechado com diagnóstico. Não pode existir fallback silencioso para execução local. Qualquer análise heurística local apresentada nesse caminho precisa ser rotulada `local-analysis-not-review` e nunca pode ser contabilizada como resultado de review nem como evidência de convergência.

## Decisão arquitetural de ativação

O RuntimeManager gateia uma review **somente quando o perfil/runtime Kiri estiver configurado/habilitado** para esse caminho; ele nunca gateia todo `review:start` indiscriminadamente. A v1 foi publicada com o caminho local direto validado, e forçar Kiri em toda revisão seria mudança massiva de comportamento de produto fora do escopo de evidência. A homologação consumidor-final deste documento aplica-se à configuração Kiri-enabled.

## Proveniência mínima auditável

Toda evidência positiva precisa correlacionar `reviewId`, `consumerId`, `operationId`, `artifactVersion`, `artifactDigest`, `manifestSelected`, referências de eventos/diagnósticos do RuntimeManager e outcome de cancelamento/release do lease. Essa correlação precisa ser durável e legível pelo ledger/artefatos, não apenas implícita em logs transitórios.

## Prova positiva mínima

A primeira prova precisa executar em Linux x64 com pacote Tauri real, reverse-RPC real, início de review pelo caminho IPC/UI do produto e modelo controlado/determinístico. O passe exige preparação `ready` antes da review, ausência de fallback local silencioso, proveniência persistida e correlação auditável. Saída controlada de modelo não é evidência de qualidade de modelo produtivo.

## Matriz negativa mínima

A matriz precisa cobrir bridge indisponível, payload runtime malformado, preparação bloqueada, cancelamento do consumidor, crash/restart de processo, timeout de preparação e observação de release do lease. Falha de infraestrutura não é passe nem refutação funcional da review; é classificação separada e fail-closed.

## Reescopo de homologação decidido pelo owner

Em 2026-12-06 o owner decidiu explicitamente que a homologação final REV-003 será **scoped to Linux x64 by owner decision; multiplatform documented out of scope**. Esta decisão não apaga dívidas: a limitação upstream de first-run no Windows e a insuficiência do hosted runner macOS permanecem registradas como dívida multiplataforma fora de escopo. Hidden-view proof execution, temporal stability N=5 e convergência consumidor-final continuam obrigatórios. Qualquer expansão futura para macOS/Windows exigirá prova nova no perfil completo, nunca perfil reduzido.

## Estado factual de proveniência em 2026-12-12

A afirmação anterior de que a microfatia produtiva persistia proveniência no caminho real `startAgentReview` está datada e não descreve o `main` atual. A persistência existiu em `4971843f` ("Persist runtime provenance for product reviews"), mas foi removida no cutover `cf5ff261` ("Cut over workspace reviews to async REV admission") junto com `review-service.ts`.

No `main` atual, a tabela `agent_review_runtime_provenance` existe no schema SQLite e é exercida apenas como schema/teste; não há writes/reads produtivos dessa tabela. O caminho atual `startWorkspaceReviewAction`/`startReviewerExecution`/`prepareReviewContextInvocation` não consome Kiri RuntimeManager reverse-RPC antes da review. Portanto a implementação produtiva que tornará verdadeira a afirmação de proveniência/consumo ainda precisa ocorrer na Etapa 2; este documento não a trata como fato presente.

## Escopo de claims

Mesmo um passe inicial será evidência Linux x64 do consumo produto-final do RuntimeManager em uma revisão controlada. Não será READY produto-wide, suporte multiplataforma, homologação REV-003, homologação de consumidor final temporal, nem evidência de workload de agente sandboxed no runtime.
