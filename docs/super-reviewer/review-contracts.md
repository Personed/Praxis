# Contratos REV-001 de revisão

Estes contratos são a fronteira serializável proposta para o Super Agente Revisor. A representação canônica de máquina está em [`contracts/review-contracts.json`](contracts/review-contracts.json); os cenários obrigatórios estão no mesmo arquivo em `fixtures`.

## Regras transversais

- `contractVersion` e cada `schemaVersion` começam em `1`. Mudança incompatível incrementa a versão e deve ser rejeitada explicitamente por consumidores antigos.
- IDs de origem (`originSessionId`, `originAgentRunId`, `originMessageId`) são imutáveis após a criação da ReviewRun.
- Toda execução usa sessão filha Pi nova, computador lógico, volume e browser profile exclusivos da revisão. Retomada é permitida apenas com o mesmo `runId`, journal e revisão de contexto; uma invocação nova cria outra ReviewRun.
- Execução, parecer, cobertura, testes e evidências são dimensões independentes. Infraestrutura quebrada pode bloquear a execução sem virar defeito do produto revisado; zero testes nunca é suíte aprovada.
- `ReviewFinding.confidence="hypothesis"` registra hipótese sem tratá-la como defeito comprovado. Somente `confirmed` pode alimentar veredito de defeito comprovado.
- Resultados parciais são permitidos com `coverageStatus="partial"` e/ou `evidenceStatus="incomplete"`, desde que a lacuna seja explícita.
- O transporte de ambiente é autenticado, versionado e confinado ao `runId`. Caminhos ou handles vindos do container nunca concedem acesso arbitrário ao host.
- Modelo, provider e effort/thinking permanecem os selecionados no Praxis. `ReviewRun.modelSelection` registra essa seleção como proveniência imutável; o contrato não contém fallback, troca automática ou segundo scheduler.

## Entidades

`ReviewRun` é a raiz de ownership lógico. A máquina de execução começa em `queued` e passa por `snapshotting`, `preparing`, `running` e `collecting`. O ledger também registra `blocked`, `cancelling` e os estados terminais `cancelled`, `completed` e `failed`. O parecer em `reviewVerdict` e as dimensões de cobertura, testes, patches e evidências têm estados próprios. O contrato de transições está na [REV-007](./rev007-ledger-contract.json).

`ReviewContextBundle` congela objetivo, critérios, instruções/decisões por referência, anexos autorizados, cursor de histórico e manifesto do snapshot. O modelo recebe índice/resumo; o pacote continua consultável. Omissões são explícitas.

`ReviewEnvironment` identifica recursos exclusivos por `runId`: computador lógico, volume, rede e browser profile. `transport` registra versão, autenticação e escopo. Recursos compartilhados só aparecem como cache read-only com chave e digest.

`ReviewFinding` contém localização, impacto, condição, reprodução, severidade e grau de comprovação. `confirmed` exige evidência ligada; `hypothesis` pode ter evidência parcial mas não comprova defeito.

`TestResult` liga comando, tentativa, framework/origem, critérios e artefatos. Falha de infraestrutura usa `status="infrastructure_failed"` e não é contada como reprovação funcional.

`Artifact` é uma referência host-controlada com hash, tamanho, completude, proveniência e política de retenção. `storageKey` é relativo e resolvido somente pelo host.

## Fixtures obrigatórias

`contracts/review-contracts.json` cobre:

1. sucesso com evidência completa;
2. bloqueio de infraestrutura com parecer inconclusivo e ausência explícita de achado e mídia;
3. cancelamento confirmado enquanto os recursos ainda estão sob lease;
4. cobertura parcial e evidência incompleta em uma revisão com achado confirmado;
5. hipótese sem reprodução conclusiva;
6. retomada da mesma revisão com journal.

As fixtures usam dados sintéticos para exercitar forma, escopo de identidade, retomada e vínculo entre execução e evidência. A qualificação real segue a [matriz de aceite](./acceptance.md).
