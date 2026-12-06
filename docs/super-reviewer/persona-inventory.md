# Inventário REV-001 — reaproveitamento Persona

- Data da reconciliação: 2026-12-05.
- Praxis reconciliado: `5625eb3ebad8c7f1b2c55fccb63281d8474760ea` (`main`, após integrar o ciclo de vida REV-007).
- Persona reconciliado: `f0753e8b152ba6ea91cf12246134c0b7df171574`.
- Licença do Persona nesse SHA: MIT (`LICENSE`, Copyright 2026 Personed).
- Estado: inventário de contrato. “Implementado no Persona” não significa homologado no Praxis.

## Caminho produtivo atual do Praxis

O caminho real de uma invocação de subagente é:

1. a ferramenta `task` chama `runSubagent` em `PiSdkRuntime`;
2. `PiSdkRuntime.runSubagent` valida a sessão pai, impede subagente aninhado, resolve `model: "inherit"` para o modelo efetivo da sessão pai e cria uma sessão filha Pi nova com `parentSessionId`;
3. o isolamento opcional cria um worktree Git por sessão filha; `readOnly` nunca recebe worktree gravável;
4. o resultado volta exclusivamente por `waitBackground`/`wait`; não existe turno oculto nem segundo dono da conversa;
5. `SubagentProviderRegistry` registra `modus-native` como provider padrão. O provider falha fechado quando não há delegate produtivo ligado; quando ligado por `PiSdkRuntime.getSubagentRegistry`, ele delega ao mesmo `runSubagent`/`waitBackground`/`abort` acima.

Ownership atual confirmado: `PiSdkRuntime` e o estado de sessão do Praxis são donos de sessões, filas, turnos, modelo e effort/thinking. Nenhum provider externo pode ser apenas registrado como prova de roteamento; a integração do revisor precisa entrar nesse caminho sem substituir o provider padrão nem introduzir fallback automático de modelo.

A entrada de revisão de diff `review:start` prepara Kiri pelo Rust e roda Pi em memória no diretório local ao receber prontidão. O handler usa a sessão informada no evento de resultado. O [ADR](../architecture/super-reviewer-persona-adr.md) identifica os callsites desse percurso, os responsáveis por cada estado e as etapas necessárias para chegar ao runner isolado e à outbox.

## Percursos observados no Persona

| Caminho | Evidência no SHA de origem | Uso previsto no Praxis |
| --- | --- | --- |
| Shell Tauri em Rust | `apps/desktop/src-tauri/src/main.rs` chama `kiri::ensure_ready` no caminho Windows com perfil Kiri e inicia `supervisor.mjs` para o serviço local. `preparation.rs` também chama `ensure_ready` para preparar imagens. | Adaptar aquisição, preparação e diagnóstico no RuntimeManager Rust. |
| Serviço em TypeScript | `deploy/release.json` aponta para `apps/api/src/main.ts` e `apps/controller/src/main.ts`. `packages/agent/src/open-agent.ts` instancia `ComputerRuntime` quando o driver de computador está configurado. `packages/agent/src/computer/index.ts` seleciona `DockerComputer` para a configuração Docker. | Adaptar o ciclo de recursos e a semântica de intenção e resultado. Manter sessões Pi e eventos no Praxis. |
| Serviço em Go | `internal/cli/serve.go` registra os procedimentos do agente e de computadores. Quando recebe extensões Pi, instancia um `agent.Runtime` nativo com `computers.NativeTools`. | Usar como referência de fronteira. O perfil Praxis usa o adapter do sidecar e do Rust. |

### Dependências e avisos de origem

O caminho TypeScript do Persona fixa `pi-durable` em `1.5.2`, o SDK MCP em `1.32.2` e `agent-browser` em `0.39.4` em `packages/agent/package.json`. O RuntimeManager Praxis mantém suas dependências Rust em `crates/modus-kiri-runtime/Cargo.toml` e seus pins verificáveis na matriz REV-002. A imagem REV-003 fixa a dependência `agent-browser` em `0.39.4` em `apps/desktop/rev003-image/package-lock.json`. O runtime Pi do Praxis continua selecionado pelo manifesto da própria aplicação.

O arquivo `deploy/NOTICE` do Persona identifica a origem Apache-2.0 do trecho de configuração de contêiner em `packages/agent/src/computer/docker.ts` e do `agent-browser`. Adaptações que extraiam esses trechos preservam as atribuições correspondentes junto da licença MIT do Persona e registram o SHA de integração. O adapter aprovado evita incorporar o serviço Go, o backend TypeScript ou os documentos de Bot como dependências de execução do Praxis.

## Inventário versionado dos componentes Persona

| Componente no SHA Persona | Implementação efetiva observada | Adaptação proposta no Praxis | Estado/homologação |
| --- | --- | --- | --- |
| `apps/desktop/src-tauri/src/kiri.rs` | Aquisição/instalação do runtime Kiri no shell desktop do Persona | Extrair/adaptar download, digest, versão e diagnóstico para serviço Rust do Praxis | Implementado no Persona; não homologado no Praxis; exige REV-002 |
| `apps/desktop/src-tauri/src/preparation.rs` | Operação de preparação com progresso/cancelamento | Adaptar `operationId`, checkpoint, cancelamento e persistência | Implementado no Persona; lacuna de bootstrap/restart completo |
| `packages/agent/src/computer/docker.ts` | Criação/inspeção Docker/Kiri, home `/home/persona`, labels e comando remoto/SSH | Adaptar para recursos com `runId`/`installationId`, endpoint explícito e limites por ReviewRun | Implementado no Persona para computadores persistentes; não homologado para escopo efêmero |
| `packages/agent/src/computer/runtime.ts` | `ComputerRuntime` com journal intenção/resultado, aprovação e replay protection | Reusar a semântica atrás de adapter serializável, sem documentos/Bot/pi-durable como dono | Capacidade real no Persona; adapter Praxis ainda inexistente |
| `packages/agent/src/harness/types.ts` | Tipos de engine, controles, catálogo de modelos e uso | Usar como referência de separação modelo/provider/controles; não importar ownership de Bot | Referência de contrato; não é componente executável do revisor |
| `packages/agent/src/harness/evidence.ts` | Captura/serialização de evidências de computador | Adaptar proveniência por `runId`, `testId`, `attemptId` e snapshot | Implementado no Persona; requer contrato e retenção do Praxis |
| `packages/agent/src/files.ts` | Publicação durável de arquivos com layout do produto | Adaptar importação streaming e mídia longa para `ArtifactStore` | Implementado no Persona; limites/formato ainda não homologados |
| `deploy/workspace.Dockerfile` | Imagem de workspace do computador Persona | Derivar perfil de revisão com digest e ferramentas aprovadas | Implementado no Persona; perfil de revisão e browser não homologados |
| `apps/web/src/features/chat/attachments.tsx` | UI de anexos/galeria | Reusar conceitos, não componente acoplado ao chat Persona | Referência UX; adaptação pendente |

## Ownership decidido para REV-001

| Estado/capacidade | Dono único | Não pode escrever |
| --- | --- | --- |
| Sessões, filas, turnos, provider/modelo/effort | Runtime Pi/sessões do Praxis | ReviewService, Kiri ou qualquer provider de ambiente |
| ReviewRun, findings, ledger, outbox | ReviewService do Praxis | Runner ou ArtifactStore |
| Instalação/runtime Kiri e handles de recursos | Serviço Rust de ambiente | ReviewService ou runner |
| Execução de comandos, browser e dados de teste | Runner confinado ao ReviewRun | Host Praxis |
| Bytes e retenção de artefatos | ArtifactStore do Praxis | Runner/container |
| Aplicação de patches | Política/autorização existente do Praxis | Revisor read-only ou runner |

## Lacunas que permanecem abertas

- O revisor ainda não possui ferramenta/callsite produtivo próprio; a ferramenta `task` atual usa o provider nativo.
- A herança de modelo do subagente está implementada (`inherit` resolve para o modelo efetivo da sessão pai); a propagação explícita de effort/thinking para uma sessão de revisão ainda precisa ser comprovada/implementada sem fallback. Essa comprovação é pré-requisito explícito de REV-006 e REV-017 antes de qualquer implementação depender de `modelSelection.effortId` herdado.
- O serviço de revisão de diff e o store de ciclo de vida REV-007 existem. O transporte de comandos do runner, o `ArtifactStore` e a entrega idempotente ainda dependem de REV-006/008/009/012.
- As provas REV-002 e REV-003 registram bootstrap, browser e mídia em Linux x64 no perfil executado. A qualificação do pacote Praxis é acompanhada pela REV-016.
- Não há migração de ownership para Rust; quando ocorrer, será transferência explícita sem dupla escrita.

Este inventário deve ser atualizado quando qualquer trecho for copiado ou extraído, registrando SHA de origem, SHA de integração, adaptação local e teste de contrato correspondente.
