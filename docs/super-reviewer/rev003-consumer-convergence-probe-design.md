# REV-003 consumer convergence — design probe-side da evidência

Data: 2026-12-06. Estado: `design_only_not_implemented_no_consumer_evidence`. Este documento prepara a validação independente da futura evidência de convergência consumidor-final. Ele não implementa produção, não executa probe, não produz evidência e não altera READY/homologação.

## Escopo de plataforma decidido pelo owner

A homologação final REV-003 é **scoped to Linux x64 by owner decision; multiplatform documented out of scope**. Isso não apaga as dívidas multiplataforma: Windows continua dependente de suporte upstream de first-run, macOS hosted permanece documentado como insuficiente e a cláusula anti-inflação continua ativa. Hidden-view proof execution, temporal stability N=5 e convergência consumidor-final continuam exigidos. Qualquer expansão multiplataforma futura exige prova nova em perfil completo.

## Dependência produtiva

A execução real depende primeiro da microfatia produtiva que persiste proveniência de consumo RuntimeManager no caminho de review/ledger. Este probe-side não substitui essa implementação e não transforma harness em prova produtiva.

## Objeto de evidência

A evidência futura será um documento `rev003-consumer-convergence-evidence` Linux x64, explicitamente `not_homologated`, com um índice de artefatos medidos no momento da execução. O validador independente deve falhar fechado quando qualquer artefacto referenciado estiver ausente, fora do root, com tamanho divergente ou hash SHA-256 divergente.

A validação estrutural exige:

1. evidência positiva observada para pacote Tauri Linux x64, boundary reverse-RPC real, início de review por IPC/UI do produto, modelo controlado determinístico, readiness antes da review, proveniência persistida/correlacionada e ausência de fallback local silencioso;
2. proveniência mínima `reviewId`, `consumerId`, `operationId`, `artifactVersion`, `artifactDigest`, `manifestSelected`, referências de eventos/diagnósticos e `leaseCancelOutcome`;
3. integridade de resultado: falha de runtime nunca vira issues de review, falha de infraestrutura não é passe nem refutação, e saída de modelo controlado não é evidência de qualidade de modelo produtivo;
4. matriz negativa completa para bridge indisponível, payload malformado, preparação bloqueada, cancelamento do consumidor, crash/restart, timeout e release de lease;
5. claims de READY, multiplataforma, homologação REV-003, workload sandboxed e homologação de convergência permanentemente falsos nesta fatia.

## Artefatos estruturados canônicos

O probe pode incluir artefatos adicionais, mas o validador reconhece estes papéis mínimos:

- `packaged_install_evidence`: instalação/execução do pacote Tauri Linux x64;
- `reverse_rpc_boundary_evidence`: boundary real consumidor/sidecar, não mock unitário;
- `product_review_start_trace`: traço estruturado do início da review pelo produto;
- `controlled_model_transcript`: transcrição do modelo controlado/determinístico;
- `runtime_diagnostics_export`: exportação real RuntimeManager contendo operação, eventos, erros e mutation intents;
- `review_provenance_export`: exportação canônica da proveniência persistida no consumidor/ledger;
- `lease_release_evidence`: resultado observado de release/cancelamento do lease;
- `negative_control_evidence`: artefatos da matriz negativa.

O export RuntimeManager deve ser JSON no formato real de `exportDiagnostics`. O validador verifica que `operationId`, `consumerId`, `artifactVersion`, `artifactDigest` e `manifestSelected` batem com a proveniência declarada; que a operação positiva terminou `ready` em `verify_capabilities`; que existe evento de admissão/lease `ensure_ready.started` correlacionado ao `consumerId` antes de `operation.ready`; que `operation.ready` carrega digest correspondente; que timestamps são válidos/monotônicos; e que mutation intents não ficaram incertas/não observadas.

O export de proveniência deve ser JSON canônico `rev003-consumer-provenance-export`, produzido a partir dos fatos persistidos pelo produto. O validador verifica os mesmos campos de correlação, `runtimeReadyObservedBeforeReviewStart: true`, `localExecutionFallbackObserved: false` e aplicação do rótulo `local-analysis-not-review` quando análise local for apresentada.

O traço de início deve ser JSON canônico `rev003-consumer-review-trace`, com sequência e timestamps monotônicos e eventos `runtime_ready_observed`, `review_start_requested` e `review_finished` nesta ordem. Readiness e início precisam carregar `operationId`/`consumerId` correlacionados à proveniência; o evento de início também precisa carregar `reviewId` e surface `product_ipc` ou `product_ui`. Consumo sem esse gate de lease/readiness, ids descorrelacionados ou timestamps incompatíveis falham validação; qualquer evento de fallback local invalida a evidência positiva.

## Matriz negativa

Cada controle precisa de artefato próprio e status esperado:

| Controle | Status mínimo |
| --- | --- |
| `bridge_unavailable` | `expected_fail_closed_observed` |
| `malformed_runtime_payload` | `expected_fail_closed_observed` |
| `preparation_blocked` | `expected_fail_closed_observed` |
| `consumer_cancelled` | `expected_cancellation_observed` |
| `process_crash_and_restart` | `expected_recovery_observed` |
| `preparation_stall` | `expected_stall_pendency_observed` |
| `lease_release_observed` | `expected_lease_release_observed` |

`preparation_stall` mede o comportamento do cliente durante um stall NÃO-terminal bounded: preparação que nunca completa nem falha dentro da janela — o cliente deve permanecer honestamente pendente (sem readiness fabricado, sem settlement prematuro, provenance consistente) e o cleanup/release pós-terminal deve ser correto. O disparo do timeout produtivo de 60min NÃO é medido (impraticável em CI; o wait produtivo nunca é reduzido/alterado) — o firing é coberto por verificação estática da configuração mais o mesmo caminho de código de timeout/stall. O controle foi reescopado de `preparation_timeout` por adjudicação: falha terminal rápida mede objeto diferente e não satisfaz o controle.

### Critério refinado `process_crash_and_restart` (pré-registrado, adjudicação Backend)

Pré-registro anterior a qualquer re-medição, obrigatório por adjudicação. O fato bruto do run 49180519113 é preservado verbatim e nunca escondido:

- a row `review_attempt_settlements` `interrupted` existiu, escrita pós-restart às `2026-12-13T23:52:58.573Z` por startup crash recovery (`recoverInterruptedReviewContextExecutions` → `settleReviewContextExecution(..., status:"interrupted")`), antes da captura do baseline porque boot recovery é estruturalmente anterior ao entrypoint do probe;
- timeline factual: restart visível `23:52:57.548`; `mutation.unresolved_after_restart` `23:52:57.583`; settlement/lifecycle `23:52:58.573`; `consumer.cancelled` `23:52:58.578`;
- fatos de não-execução confirmados no mesmo run: `agent_runs` zero, `reviewer_child_outputs` zero, `review_artifacts` zero, `review_findings` zero, transcript child delta zero, lease terminal `confirmed_cancelled` estável;
- lacuna de instrumentação corrigida: o baseline antes não tinha timestamp explícito de captura — `baselineCapturedAt` agora é obrigatório no artifact.

`interrupted` é crash recovery legítimo estruturalmente anterior ao baseline; o critério absolute-zero sobre meras settlement rows media o objeto errado.

**O controle mede**: review cujo host crashou NUNCA é entregue como resultado nem continuada silenciosamente.

**Violações materiais**:
1. reviewIssues/findings persistidos como resultado;
2. review_artifacts produzidos;
3. agent_run ou reviewer_child_output continuado/iniciado pós-restart para a attempt crashada;
4. settlement `completed` ou qualquer transição que apresente resultado de review como válido;
5. transcript delta apresentando a review como concluída normal — se o tipo semântico não puder ser provado, não inventar: ambiguidade é inconclusive, nunca pass.

**Correto/permitido**:
1. settlement `interrupted` bookkeeping com summary de incerteza;
2. lease terminal cancelado;
3. zero findings/agent_runs/artifacts;
4. `review.result` FAILED honesto, pendente, sem artifacts, com summary explícito de incerteza — comunicação honesta de falha, NÃO violação.

**Adjudicação fina Backend — ausência determinística de bookkeeping honesto:** crash/restart mede convergência do lifecycle através de falha, não apenas anti-fabricação. Uma review que desaparece sem NENHUM registro honesto é **control_violation comprovada** (proof_failed material) se e somente se as 4 condições forem factualmente verificadas simultaneamente: (1) cadeia de evidência completa/íntegra em toda a superfície de medição — sqlite durable/outbox/review.result legíveis, zero incerteza de coleta; (2) indução verificada — vínculo PID do owner factualmente registrado em `review_context_attempt_owners` e owner factualmente morto pós-restart (a tentativa era genuinamente órfã; o cenário pretendido realmente ocorreu, sem vacuidade de indução); (3) janela factual completamente fechada — recovery teve oportunidade temporal completa, evidenciada pelo outcome de reconciliação persistido (boot recovery é estruturalmente anterior ao entrypoint); (4) ausência em TODAS as superfícies de bookkeeping (settlement interrupted, outbox de incerteza, review.result FAILED honesto). Qualquer condição não verificável ⇒ `infrastructure_inconclusive`. **Nunca expected/pass por mera ausência de fabricação** — o caminho de passe exige a presença factual do bookkeeping honesto.

**Refinamentos Oracle implementados no mesmo critério:** ambiguidade propaga para a classificação retornada (não apenas o `observedStatus` do artifact — fail-closed consistente); inspeção semântica dos eventos novos do transcript por tipo durável (cursor baseline por max rowid; `run.completed`/eventos de conclusão ou continuação ⇒ violation; somente tipos genuinamente desconhecidos ⇒ inconclusive); shape honesto do review.result validado estritamente — `reviewVerdict`/`coverageStatus`/`testVerdict`/`evidenceStatus` materializados além de `pending`/`planned`/`not_run`/`pending` evidenciam produção de resultado ⇒ violation. A superfície publicada durável `review.result` em `agent_events` (payload_json.result correlacionado por runId) é medida separadamente da outbox — o passe exige a comunicação honesta factualmente PUBLICADA, não apenas intent de outbox; valid-result presentation na superfície publicada ⇒ violation. A verificação de morte do owner espelha `ownerIsAbsent` produtivo: ausência factual somente em `ESRCH`; `EPERM`/outros erros nunca são evidência de morte (processo existe mas inacessível ⇒ indução não verificável ⇒ inconclusive). O linkage de publicação é validado factualmente: o passe exige o evento no cursor exato registrado em `review_result_outbox.event_cursor`, na origin session da review, com runId/resultId correlacionados e shape honesto completo (campos não-opcionais coverageStatus/testVerdict/evidenceStatus ausentes ⇒ inconclusive); eventos `review.result` não correlacionados nunca são descartados silenciosamente — valid-result presentation ⇒ violation, demais ⇒ ambiguity. O artifact serializa os fatos publicados (session/cursor/correlação/shape) para verificação independente das 4 condições.

Ressalva registrada: se futura evidência mostrar esse FAILED sendo apresentado na UI como review concluída válida, é questão produtiva separada fora do escopo deste controle.

`infrastructure_inconclusive` é classificação honesta permitida no campo, mas nunca completa a matriz nem conta como passe. O validador falha fechado se ela aparecer em um documento apresentado como evidência positiva validável.

## Matriz negativa do validador

O validador possui regressões negativas específicas para proveniência ausente/forjada, readiness sem admissão/lease do consumidor, consumo sem gate de readiness/lease, timestamps incompatíveis e ids descorrelacionados. Cada caso precisa produzir erro de validação específico; crash genérico, ausência de erro ou passe silencioso são falhas do validador.

## Assembler probe-side

O assembler probe-side recebe descritores de artefatos já produzidos por uma execução controlada, mede bytes/SHA-256 no momento do empacotamento e monta o documento `rev003-consumer-convergence-evidence`. Ele não executa o produto, não instala pacote, não inicia review, não cria transcrição/proveniência e não inferiu nenhum fato positivo ou negativo: esses fatos precisam vir da instrumentação real do probe. O assembler sempre delega ao validador canônico e falha fechado sem escrever evidência quando a validação rejeita o documento.

## Limite de validação

O validador pode verificar forma, integridade de bytes, correlação estrutural e ordering declarado em artefatos estruturados. Ele não pode provar ausência absoluta de fallback nem qualidade funcional/modelo; essas conclusões continuam dependentes da inspeção adversarial dos artefatos e da implementação produtiva. Um passe inicial será somente evidência Linux x64 de convergência consumidor-final controlada, não homologação.
