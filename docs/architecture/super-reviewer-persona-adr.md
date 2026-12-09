# ADR — Reaproveitamento do Persona para o Super Agente Revisor

- Data: 2026-12-05.
- Estado: arquitetura e contratos da REV-001 reconciliados com os pontos de entrada atuais do Praxis. As provas de execução seguem nas etapas REV-002 a REV-017.
- Iniciativa: [Super Agente Revisor](../super-reviewer/README.md).
- Contexto completo: [SDD](../superpowers/specs/2026-12-05-super-agente-revisor-kiri-design.md).
- Origem de referência: Praxis `81d0c112013ebbb6e72229e0a267b472e9d2d0a0`; Persona `f0753e8b152ba6ea91cf12246134c0b7df171574`.
- Base de integração do planejamento: Praxis `8a872da9c5b7d85f8e74fe93053819e9147d693a`.

## Problema e resultado

O Praxis precisa revisar uma mudança ou funcionalidade sob demanda, reproduzir problemas e devolver achados, testes e mídia à sessão que solicitou a revisão. O Persona já contém preparação Kiri, computador de trabalho, ferramentas, captura de imagens e publicação de arquivos. Integrar esses serviços evita reconstruir infraestrutura, mas os escopos de contexto, persistência e sessão diferem entre os produtos.

A decisão é adaptar os componentes de execução do Persona atrás de um contrato versionado, mantendo o runtime Pi do Praxis responsável pela conversa e pelo raciocínio do revisor.

## Decisões

### Um proprietário por estado

| Domínio | Proprietário inicial | Fronteira |
| --- | --- | --- |
| Sessões, filas, turnos, modelo, permissões e chamadas do agente | Runtime Pi no sidecar do Praxis | APIs atuais de sessão/subagente |
| ReviewRun, contexto, plano, findings, ledger e outbox | ReviewService no sidecar | Contratos serializáveis e persistência local do Praxis |
| Instalação Kiri, operação de preparação, versão, engine e handles de recursos | Serviço Rust integrado ao shell | IPC autenticado com identidade, versão e cancelamento |
| Processos, browser e dados de teste da revisão | Runner no ambiente Kiri | Comandos/eventos com runId, commandId e attemptId |
| Importação, autorização e retenção dos artefatos | ArtifactStore do Praxis | IDs resolvidos pelo host, bytes fora do EventStore |
| Projeção de evidências e aceite | QA adapter + harness existente | Entrada tipada, vinculada ao snapshot |
| Parecer, progresso, mídia e ações de patch | Renderer React do Praxis | Leitura/eventos; sem acesso direto ao socket Kiri |
| Autorização e escrita de patches no workspace original | Aplicador Praxis sob a política de autorização existente | REV-013 valida base, buffers e hash do conteúdo revalidado |

O serviço Rust escreve o estado de preparação/recursos; o sidecar escreve o estado lógico da revisão. Eventos unem os dois sem permitir que ambos escrevam a mesma transição lógica. A migração Rust futura deve transferir ownership explicitamente. Não criar um segundo scheduler de sessões na integração.

A propriedade atual de sessões/filas é documentada em [agent-runtime-rust-migration.md](./agent-runtime-rust-migration.md). A UI e a ponte seguem [tauri-migration.md](../tauri-migration.md).

### Ciclo de vida separado do contexto

O instalador, engine e imagens podem estar preparados antes de uma chamada. Cada invocação cria uma sessão filha e um ambiente lógico próprios, com snapshot de contexto, arquivos de trabalho, volume, dados de teste e browser profile novos.

O cache compartilhado só recebe dependências reutilizáveis com chave por projeto/lockfile/arquitetura/confiança. Não recebe conversa, memória de agente, cookies ou arquivos mutáveis de outra execução. Retomar uma revisão existente exige o mesmo runId e o journal da execução; invocar uma nova revisão nunca retoma a sessão de um Bot persistente.

### O que reaproveitar

| Persona | Ação no Praxis | Lacuna que a adaptação precisa fechar |
| --- | --- | --- |
| `apps/desktop/src-tauri/src/kiri.rs` | Adaptar aquisição, integridade, instalação e detecção | Bootstrap sem assistente quando suportado; reinício e diagnóstico completos |
| `apps/desktop/src-tauri/src/preparation.rs` | Adaptar operação identificada, progresso e cancelamento | Persistência/retomada e propagação do erro até a UI |
| `packages/agent/src/computer/docker.ts` | Adaptar criação/inspeção e limites | Recursos por ReviewRun; endpoint explícito; preservar instalações externas |
| `packages/agent/src/computer/runtime.ts` | Reusar semântica de intenção/resultado | Remover dependência de documentos/Bots/pi-durable por adapter |
| `deploy/workspace.Dockerfile` | Derivar perfil de revisão | Digest, ferramentas compatíveis e política de browser comprovados |
| `packages/agent/src/harness/evidence.ts` | Adaptar captura com proveniência | Achado, caso, tentativa, snapshot e vídeo/trace |
| `packages/agent/src/files.ts` | Adaptar publicação durável | Streaming, arquivos maiores que o limite atual e mídia parcial |
| `apps/web/src/features/chat/attachments.tsx` | Reusar conceitos de galeria/arquivo | Componentes Praxis e player compatível com webviews reais |

Os componentes estão na [revisão de referência do Persona](https://github.com/Personed/Persona/tree/f0753e8b152ba6ea91cf12246134c0b7df171574). O inventário de REV-001 deve registrar origem, licença, alterações locais, API realmente ativa e teste de contrato de cada trecho importado.

A reconciliação inicial está em [persona-inventory.md](../super-reviewer/persona-inventory.md), e os contratos/fixtures serializáveis em [review-contracts.md](../super-reviewer/review-contracts.md).

A primeira entrega pode adaptar o código necessário mantendo o registro de origem. Extrair um pacote compartilhado só quando houver fronteira estável e consumidores reais. Importar o backend inteiro do Persona ou outro dono da conversa ampliaria desnecessariamente a integração.

### Roteamento e ferramentas

#### Caminho observado no Praxis

O handler `review:start` autoriza o emissor, exige `sessionId` e delega a admissão a `startWorkspaceReviewAction`. A ação registra o evento factual `review.requested`, resolve o modelo efetivo sem fallback silencioso, admite o `ReviewRun` no ledger, congela o snapshot canônico e despacha a sessão filha Pi read-only pelo serviço REV compartilhado. O IPC retorna apenas a admissão assíncrona; o estado terminal do usuário é `review.result`, publicado pela outbox durável. [IPC](../../apps/desktop/src/main/ipc/register-app-ipc.ts) · [Admissão](../../apps/desktop/src/main/agent/review-action.ts) · [Serviço REV](../../apps/desktop/src/main/agent/review-execution-service.ts) · [Runtime Pi](../../apps/desktop/src/main/agent/pi-sdk-runtime.ts)

O fluxo legado `startAgentReview`/Kiri/diff em memória foi removido no cutover produtivo. `agent_reviews` e `review:list` permanecem apenas como leitura histórica de registros antigos; novas revisões não emitem `review.completed`/`review.failed` nem gravam nessa tabela. A contenção de v1 é `host-pi-canonical-copy-readonly:v1` no nível de ferramenta; Kiri/REV-012 e retenção/REV-009 ficam como residuais pós-v1 documentados, não como claim de homologação.

#### Caminho do Super Agente Revisor

O provider deve ser alcançado pelo caminho produtivo. A ferramenta `task` atual chama `runSubagent`; somente registrar um provider não prova roteamento. Acrescentar um perfil explícito de execução para o revisor, preservando o provider nativo padrão e a rejeição de identidades desconhecidas.

A ponte mantém o modelo, provedor e nível de raciocínio escolhidos pelo usuário. Ferramentas de projeto do revisor executam no ambiente designado; indisponibilidade Kiri produz bloqueio tipado. A autorização já existente no Praxis continua sendo a fonte de política, inclusive para aplicação de patch.

O super revisor resolve a origem no sidecar, grava o `ReviewRun` e o contexto congelado e usa o RuntimeManager para preparar o perfil. A sessão filha Pi recebe a seleção de modelo da origem e ferramentas ligadas ao runner daquela revisão. Ao encerrar, as evidências persistidas e a outbox usam os IDs imutáveis de origem para atualizar o cartão. A sessão pai recebe o resultado pelo `wait` existente.

O perfil especializado permite os comandos necessários dentro do ambiente autorizado. Não ampliar as capacidades dos reviewers read-only existentes nem disponibilizar o terminal genérico do host como fallback.

### Contrato do ambiente

REV-001 define um contrato serializável com os seguintes grupos:

- Versão de protocolo, capabilities, perfil de imagem e versão do runtime.
- `runId`, `operationId`, `commandId`, `attemptId` e chave de idempotência.
- Preparar, criar, inspecionar, executar, interromper, coletar e remover recursos próprios.
- Journal com intenção antes do despacho, resultado observado e estado de resultado desconhecido.
- Eventos ordenados, limites de payload e referências de logs/artefatos.
- Erros com código, etapa, causa observada, recuperabilidade e ação.
- Encerramento e retomada com leases, ownership e deadlines.

Os nomes acima são contratos propostos, não comandos disponíveis do Kiri. Versão incompatível deve produzir erro explícito. Uma API de execução não pode aceitar caminhos arbitrários do host, socket do engine ou credenciais principais do provedor como payload do projeto.

### Achados e evidências

O revisor produz `ReviewFinding` com localização, impacto, condição, snapshot e grau de comprovação. O parecer e o veredito dos testes são dimensões distintas. Falha de infraestrutura registra investigação bloqueada; zero testes não equivale a suíte aprovada.

O supervisor persiste fatos de execução. Relatórios do projeto são validados como entrada não confiável e preservam sua origem; hashes confirmam os bytes armazenados, sem certificar a qualidade das asserções. O QA recebe uma projeção tipada, enquanto o ledger integral preserva todas as tentativas.

Os bytes de screenshot, vídeo e trace são importados antes de remover o ambiente. A publicação na conversa usa a origem imutável da ReviewRun e uma outbox idempotente. O cartão atualiza por eventos; a entrega ao agente pai continua pelo mecanismo `wait`, sem criar turno oculto.

### Compatibilidade e gates

A integração deve coordenar com os trabalhos existentes:

| Frente existente | Relação |
| --- | --- |
| [#895 — consolidação do harness](https://github.com/Personed/Praxis/issues/895) | Regras de aceite e evidência no SHA integrado continuam válidas |
| [#896 — isolamento](https://github.com/Personed/Praxis/issues/896) | Reusar garantias pertinentes e comprovar o ambiente Kiri |
| [#897 — CDP](https://github.com/Personed/Praxis/issues/897) | Browser do runner dedicado; preservar o contrato do browser pessoal |
| [#898 — posse e admissão](https://github.com/Personed/Praxis/issues/898) | Identidade de sessão/run e admissão fail-closed |
| [#899 — CSP e rede](https://github.com/Personed/Praxis/issues/899) | Mídia/preview com origem controlada; preservar proteção de rede |
| [#901 — runtime](https://github.com/Personed/Praxis/issues/901) | Recuperação, runs órfãos e lifecycle |
| [#902 — contexto](https://github.com/Personed/Praxis/issues/902) | Snapshot coerente e referências contextuais |
| [#903 — Verifier-First](https://github.com/Personed/Praxis/issues/903) | Proveniência, revisão, zero-test e suporte por framework |
| [#904 — sessões longas](https://github.com/Personed/Praxis/issues/904) | Paginação/spill com quotas e contexto por revisão |

Essas issues são referências de coordenação. A abertura deste planejamento não as conclui nem congela seus estados atuais. Cada implementação reconcilia o SHA de integração e depende dos subcritérios efetivamente utilizados.

## Alternativas consideradas

| Alternativa | Avaliação |
| --- | --- |
| Implementar todo ambiente a partir do zero | Descarta a base existente do Persona e aumenta o trabalho de instalação/captura |
| Executar o Persona completo como segundo agente | Introduz sessões, persistência e contexto com escopos diferentes do Praxis |
| Usar browser e diretório pessoais diretamente | Não entrega ambiente por revisão nem separação das alterações concorrentes |
| Adaptar serviços Persona com ownership explícito | Escolha proposta; requer testes de contrato e manutenção da origem |

## Consequências e decisões pendentes

O trabalho novo concentra-se no domínio de revisão, snapshot fiel, roteamento, ledger completo, vídeo durável, QA, entrega e patch. O instalador Persona é uma base útil, mas seu fluxo atual de primeiro uso Windows não comprova a experiência silenciosa completa.

REV-002 resolve a matriz de SO/arquitetura e a viabilidade do bootstrap suportado. REV-003 resolve codecs, captura e perfil de browser. REV-017 fixa corpus, rubrica e limites de qualidade antes da avaliação do candidato. REV-016 libera somente o escopo comprovado no pacote real.

Não há escolha definitiva de sistemas do primeiro lançamento, limites de recursos ou metas de latência/custo neste ADR. Esses valores serão medidos e registrados nos gates correspondentes. As correções são opcionais por invocação, mas a entrega completa da iniciativa inclui seu modo, com gate próprio.
