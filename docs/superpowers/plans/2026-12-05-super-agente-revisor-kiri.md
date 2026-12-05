# Plano de implementação — Super Agente Revisor com Kiri e Persona

Data: 2026-12-05. Base de integração: `8a872da9c5b7d85f8e74fe93053819e9147d693a`.

Meta de entrega: 19/12/2026. Execução por agentes de IA autônomos (1 coordenador + 4 construtores); Gabriel revisa somente no final, para ajustes.

**Épico:** [Super Agente Revisor](https://github.com/Personed/Praxis/issues/921). **Estado:** planejamento publicado; nenhuma implementação ou homologação do recurso é declarada por esta PR.

[Índice](../../super-reviewer/README.md) · [SDD](../specs/2026-12-05-super-agente-revisor-kiri-design.md) · [ADR](../../architecture/super-reviewer-persona-adr.md) · [aceite](../../super-reviewer/acceptance.md) · [instalação](../../super-reviewer/installation.md) · [backlog JSON](../../super-reviewer/backlog.json)

## Resultado de produto

Uma ação na sessão cria uma revisão nova. O revisor recebe contexto e arquivos congelados, usa um ambiente Kiri próprio, investiga o escopo pedido e devolve achados, cobertura, todos os testes/tentativas e mídia real à sessão original. Quando solicitado, prepara correções na cópia e oferece patch verificado, preservando edições concorrentes.

A instalação/configuração é responsabilidade do Praxis, determinística e discreta no caminho suportado. Requisitos obrigatórios do SO aparecem com causa, ação e retomada. O Persona fornece a base de infraestrutura; o Praxis mantém sessões, modelo, domínio de revisão, QA e aplicação de patches.

## Organização do trabalho

O plano contém **17 pacotes, 121 tarefas de implementação, 100 critérios específicos de aceite e 36 critérios transversais AC**. Cada pacote tem uma issue com checklist, dependências, fontes e evidência esperada.

- M0–M4 são marcos de entrega do plano. Datas e responsáveis individuais ainda não foram atribuídos.
- P0 identifica riscos fundamentais e gates de confiabilidade; P1 identifica implementação funcional essencial. Todos os itens fazem parte da iniciativa.
- Dependências prevalecem sobre prioridade e ordem numérica. É possível desenvolver contratos e testes de componentes em paralelo; fechar um pacote exige os contratos/provas de que depende.
- O estado operacional é mantido nas issues. Os checklists deste documento registram o escopo inicial; não são sincronizados automaticamente pelo GitHub.
- Uma issue pode ser implementada por várias PRs focadas. Não exigir que cada pacote seja uma PR única.
- Os gates e remediações do [Harness 2.0](../../harness-production-consolidation.md) continuam válidos. Este plano coordena os pontos necessários sem fechar ou duplicar suas evidências.

- Execução autônoma multiagente: agentes de IA que conversam entre si o tempo todo, sem revisão intermediária do Gabriel; ele revisa somente no final, para ajustes.
- Estrutura: 1 coordenador (dono dos contratos, do backlog e dos merges) + 4 construtores.
- 6º agente (modelo frontier) a partir de ~07/12, quando o limite do Devin retornar, como reforço de qualidade/entregas.
- Sem assinatura em nada: nenhum pacote, instalador ou artefato exige assinatura.
- Tudo que bloquear pode ser removido do escopo, com a remoção registrada no épico e nos documentos, com impacto explícito.
- Qualificação por SO no M4: cada agente roda em um SO nativo diferente, cobrindo Windows, Linux e macOS; os gates RC-R/RC-C continuam valendo, executados em SO nativo e sem assinatura.

## Marcos e gates

| Marco | Pacotes | Critério para avançar |
| --- | --- | --- |
| M0 — Contratos e viabilidade | REV-001, REV-002, REV-003 | Ownership/contratos definidos; bootstrap e mídia provados no perfil candidato; bloqueios e matriz registrados |
| M1 — Fundação durável e preparação | REV-004, REV-005, REV-007, REV-009, REV-012, REV-014, REV-015 | Preparação, snapshot, ledger, artefatos, entrega, diagnóstico, cancelamento e recuperação verificáveis antes do agente completo |
| M2 — Primeira revisão completa | REV-006, REV-008, REV-010, REV-011, REV-017 | Defeito conhecido e controle limpo avaliados pelo caminho real, com mídia persistida e entrega recuperável à origem |
| M3 — Correções vinculadas | REV-013 | Patch antes/depois com base, conflitos, journal, preservação de buffers e revalidação |
| M4 — Pacote e liberação | REV-016 | Empacotamento e qualificação do pacote nas combinações anunciadas, executada pelos agentes em SO nativo (Windows, Linux e macOS), sem assinatura; RC-R no pacote das combinações anunciadas; RC-C adicional para correções e conclusão integral da iniciativa |

A primeira vertical completa é **M2/PV**, e depende da fundação M0/M1. Provas de M0 podem usar um harness mínimo e reproduzível antes do serviço de produto, evitando dependência circular.

M4 contém dois gates. **RC-R** libera revisão no escopo homologado. **RC-C** acrescenta aplicação de correções e depende de REV-013. A iniciativa integral só termina com ambos; um lançamento progressivo que declare apenas revisão não elimina o trabalho de correções. Os dois gates são executados pelos próprios agentes, cada um em um SO nativo diferente (Windows, Linux e macOS), e não exigem assinatura de pacotes ou instaladores.

A viabilidade Windows é investigada em M0. Um bloqueio nesse bootstrap sai do escopo com registro, em vez de travar a liberação, sem impedir uma PV em outra combinação declarada. O usuário ainda não selecionou SOs do primeiro lançamento.

## Ordem sugerida e paralelismo

1. Concluir REV-001 e iniciar as provas REV-002/003.
2. Após os contratos, avançar contexto/snapshot (REV-005) e ledger (REV-007) em paralelo à viabilidade do runtime.
3. Com o bootstrap provado, adaptar o serviço (REV-004) e a interface de preparação (REV-014).
4. A partir da prova de mídia e do ledger, construir artefatos (REV-009), publicação/recuperação (REV-012) e quotas/limpeza (REV-015).
5. Integrar o perfil Pi (REV-006), runner (REV-008), QA (REV-010) e cartão (REV-011).
6. Executar a avaliação independente (REV-017) e a primeira vertical. A definição do corpus pode começar após REV-001; seu gate exige o fluxo integrado.
7. Implementar patches (REV-013) e empacotar e qualificar o pacote (REV-016) com os agentes em SO nativo, aproveitando em RC-R o que já estiver completo e exigindo RC-C para o modo de correções; sem assinatura.

As dependências abaixo são a fonte precisa da sequência. Em particular, REV-012 depende dos contratos de ledger/artefatos; sua implementação e suas provas de publicação podem usar um produtor determinístico antes da integração Pi. A primeira vertical comprova depois a cadeia conjunta.

## Mapa de dependências

| ID / issue | Entrega | Marco | Prioridade | Depende de |
| --- | --- | --- | --- | --- |
| [REV-001](https://github.com/Personed/Praxis/issues/922) | Inventário Persona e contratos de revisão com ownership explícito | M0 | P0 | — |
| [REV-002](https://github.com/Personed/Praxis/issues/923) | Homologar Kiri e comprovar bootstrap automático por sistema e arquitetura | M0 | P0 | [REV-001](https://github.com/Personed/Praxis/issues/922) |
| [REV-003](https://github.com/Personed/Praxis/issues/924) | Homologar browser, vídeo, trace e exportação no perfil Kiri de revisão | M0 | P0 | [REV-002](https://github.com/Personed/Praxis/issues/923) |
| [REV-004](https://github.com/Personed/Praxis/issues/925) | Adaptar RuntimeManager Kiri do Persona com preparação persistente e automática | M1 | P0 | [REV-001](https://github.com/Personed/Praxis/issues/922), [REV-002](https://github.com/Personed/Praxis/issues/923) |
| [REV-005](https://github.com/Personed/Praxis/issues/926) | Contexto congelado e snapshot fiel do projeto na invocação | M1 | P1 | [REV-001](https://github.com/Personed/Praxis/issues/922) |
| [REV-006](https://github.com/Personed/Praxis/issues/931) | Perfil de revisão e roteamento real do Pi para o ambiente Kiri | M2 | P1 | [REV-004](https://github.com/Personed/Praxis/issues/925), [REV-005](https://github.com/Personed/Praxis/issues/926), [REV-007](https://github.com/Personed/Praxis/issues/927), [REV-012](https://github.com/Personed/Praxis/issues/929), [REV-015](https://github.com/Personed/Praxis/issues/930) |
| [REV-007](https://github.com/Personed/Praxis/issues/927) | Ledger durável e lifecycle básico de revisões, achados e testes | M1 | P0 | [REV-001](https://github.com/Personed/Praxis/issues/922) |
| [REV-008](https://github.com/Personed/Praxis/issues/932) | Implementar runner de investigação web e CLI com resultados completos | M2 | P0 | [REV-003](https://github.com/Personed/Praxis/issues/924), [REV-006](https://github.com/Personed/Praxis/issues/931), [REV-007](https://github.com/Personed/Praxis/issues/927) |
| [REV-009](https://github.com/Personed/Praxis/issues/928) | Adaptar evidências do Persona para artefatos duráveis e mídia longa | M1 | P0 | [REV-003](https://github.com/Personed/Praxis/issues/924), [REV-007](https://github.com/Personed/Praxis/issues/927) |
| [REV-010](https://github.com/Personed/Praxis/issues/933) | Integrar fatos do runner ao QA sem perder proveniência ou cobertura | M2 | P0 | [REV-008](https://github.com/Personed/Praxis/issues/932), [REV-009](https://github.com/Personed/Praxis/issues/928) |
| [REV-011](https://github.com/Personed/Praxis/issues/935) | Criar cartão de revisão com achados, cobertura e evidências reproduzíveis | M2 | P0 | [REV-007](https://github.com/Personed/Praxis/issues/927), [REV-009](https://github.com/Personed/Praxis/issues/928), [REV-010](https://github.com/Personed/Praxis/issues/933), [REV-012](https://github.com/Personed/Praxis/issues/929), [REV-014](https://github.com/Personed/Praxis/issues/934) |
| [REV-012](https://github.com/Personed/Praxis/issues/929) | Entrega idempotente à sessão original e recuperação de revisões | M1 | P1 | [REV-007](https://github.com/Personed/Praxis/issues/927), [REV-009](https://github.com/Personed/Praxis/issues/928) |
| [REV-013](https://github.com/Personed/Praxis/issues/936) | Preparar e aplicar patches por achado preservando edições concorrentes | M3 | P1 | [REV-005](https://github.com/Personed/Praxis/issues/926), [REV-008](https://github.com/Personed/Praxis/issues/932), [REV-009](https://github.com/Personed/Praxis/issues/928), [REV-010](https://github.com/Personed/Praxis/issues/933), [REV-011](https://github.com/Personed/Praxis/issues/935), [REV-012](https://github.com/Personed/Praxis/issues/929) |
| [REV-014](https://github.com/Personed/Praxis/issues/934) | Integrar instalação discreta, diagnóstico específico e recuperação à interface Praxis | M1 | P0 | [REV-002](https://github.com/Personed/Praxis/issues/923), [REV-004](https://github.com/Personed/Praxis/issues/925) |
| [REV-015](https://github.com/Personed/Praxis/issues/930) | Aplicar quotas e finalizar reviews com cancelamento, evidências e limpeza controlada | M1 | P0 | [REV-004](https://github.com/Personed/Praxis/issues/925), [REV-007](https://github.com/Personed/Praxis/issues/927), [REV-009](https://github.com/Personed/Praxis/issues/928) |
| [REV-016](https://github.com/Personed/Praxis/issues/938) | Homologar o pacote Tauri e liberar revisão e correções por plataforma | M4 | P0 | [REV-011](https://github.com/Personed/Praxis/issues/935), [REV-012](https://github.com/Personed/Praxis/issues/929), [REV-014](https://github.com/Personed/Praxis/issues/934), [REV-015](https://github.com/Personed/Praxis/issues/930), [REV-017](https://github.com/Personed/Praxis/issues/937) |
| [REV-017](https://github.com/Personed/Praxis/issues/937) | Avaliação independente do revisor e fidelidade dos achados | M2 | P1 | [REV-006](https://github.com/Personed/Praxis/issues/931), [REV-008](https://github.com/Personed/Praxis/issues/932), [REV-010](https://github.com/Personed/Praxis/issues/933), [REV-011](https://github.com/Personed/Praxis/issues/935) |

**Dependência condicional:** REV-016 requer REV-013 para RC-C. Todos os demais pré-requisitos da tabela são obrigatórios para o pacote completo.

## Coordenação com o backlog existente

| Issue existente | Integração nesta iniciativa |
| --- | --- |
| [#895](https://github.com/Personed/Praxis/issues/895) | Consolidação do harness e política de evidência |
| [#896](https://github.com/Personed/Praxis/issues/896) | Isolamento do runtime e recursos |
| [#897](https://github.com/Personed/Praxis/issues/897) | CDP e browser dedicado |
| [#898](https://github.com/Personed/Praxis/issues/898) | Identidade, posse e admissão de subagentes |
| [#899](https://github.com/Personed/Praxis/issues/899) | CSP, acesso à mídia, rede e credenciais |
| [#901](https://github.com/Personed/Praxis/issues/901) | Lifecycle, recuperação e runs órfãos |
| [#902](https://github.com/Personed/Praxis/issues/902) | Contexto e snapshot coerentes |
| [#903](https://github.com/Personed/Praxis/issues/903) | QA/Verifier-First e proveniência |
| [#904](https://github.com/Personed/Praxis/issues/904) | Paginação, sessões longas e quotas |

A relação é por subcritério utilizado. Reconciliar código e estado no SHA de cada implementação; o planejamento não presume que uma issue aberta ainda careça de tudo nem que um módulo existente já esteja homologado.

## Pacotes e tarefas

### REV-001 — Inventário Persona e contratos de revisão com ownership explícito

**Issue:** [REV-001](https://github.com/Personed/Praxis/issues/922) · **Marco:** M0 · **Prioridade:** P0 · **Área:** Arquitetura / runtime

ADR de integração, inventário versionado dos componentes reaproveitados e contratos serializáveis de ReviewRun, ReviewContextBundle, ReviewEnvironment, ReviewFinding, TestResult e Artifact.

**Dependências para conclusão:** nenhuma.

**Tarefas de implementação:**

- [ ] Mapear os callsites produtivos do Praxis e a implementação efetivamente utilizada no Persona, distinguindo TypeScript, Rust, Go e módulos ainda não roteados.
- [ ] Definir um único proprietário para sessões/modelo/effort/turnos, runtime Kiri, ledger da revisão, artefatos e aplicação de patches; preservar Pi e o provedor escolhido no Praxis.
- [ ] Fixar os SHAs de origem dos componentes Persona, dependências, licenças/avisos e adaptações necessárias; escolher extração versionada ou adapter, sem importar o produto Persona inteiro.
- [ ] Especificar IDs de origem imutáveis, snapshots, tentativas, capabilities, eventos, estados e erros; separar execução, parecer, cobertura, resultado dos testes e completude das evidências.
- [ ] Definir o escopo review-run: sessão nativa nova, computador lógico, volume e browser profile exclusivos; retomada permitida apenas dentro da mesma revisão.
- [ ] Estabelecer a fronteira de ferramentas confinadas, transporte autenticado e versionado, proveniência dos resultados e migração futura de ownership sem dupla escrita.
- [ ] Relacionar as dependências com o épico Harness 2.0 e suas issues, sem transferir crédito, alterar critérios históricos ou fechar remediações existentes por documentação.

**Verificação exigida:**

- Revisão cruzada do ADR contra os callsites do Praxis e os contratos do Persona nos SHAs registrados.
- Fixtures de contrato para sucesso, bloqueio, cancelamento, evidência incompleta, hipótese e retomada da mesma revisão.
- Checagem de consistência entre SDD, backlog, matriz de capacidades e dependências das issues existentes.

**Aceite rastreável:** contratos e ADR revisados; os critérios específicos completos estão na issue e no [backlog estruturado](../../super-reviewer/backlog.json).

### REV-002 — Homologar Kiri e comprovar bootstrap automático por sistema e arquitetura

**Issue:** [REV-002](https://github.com/Personed/Praxis/issues/923) · **Marco:** M0 · **Prioridade:** P0 · **Área:** Runtime / plataformas

Matriz versionada de compatibilidade e relatório de viabilidade do bootstrap real, com artefatos aprovados, requisitos, método de preparação, endpoint, capacidades comprovadas e bloqueadores por SO/arquitetura. Qualificar candidatos Windows, Linux e macOS sem declarar antecipadamente quais serão lançados.

**Dependências para conclusão:** [REV-001](https://github.com/Personed/Praxis/issues/922).

**Tarefas de implementação:**

- [ ] Inventariar o caminho Kiri do Persona e separar instalação do pacote, preparação WSL/distro/engine e verificação de capacidades; usar a revisão de origem fixada pela REV-001.
- [ ] Definir manifest candidato com SO/versão/arquitetura, distribuição Linux quando pertinente, versão Kiri, URL/hash do pacote, imagem/digest e capacidades exigidas; registrar planned, verified, blocked e not_selected por combinação.
- [ ] Provar Windows com WSL pronto até execução de container sem janela Kiri; provar WSL ausente com autorização nativa, checkpoint, reinício escolhido pelo usuário e retomada.
- [ ] Caso não exista entrada headless suficiente na versão homologada, registrar a integração/contribuição necessária como bloqueador de suporte Windows; não inventar flags nem usar escrita não homologada em setup.json para simular sucesso.
- [ ] Provar macOS com daemon/endpoint explícito e setup mínimo; provar Linux apenas nos mecanismos de pacote/serviço declarados, registrando permissões e coexist��ncia.
- [ ] Verificar artefatos realmente distribuídos pela inspeção do pacote aprovado.
- [ ] Qualificar engine existente compatível/incompatível e Docker coexistente sem alterar contexto global ou recursos alheios; não presumir múltiplos daemons Kiri privados lado a lado.
- [ ] Registrar política Chromium do perfil derivado do Persona, inclusive --no-sandbox hoje presente, e requisitos reais de isolamento; coordenar prova de mídia com REV-003. Não ampliar privilégios automaticamente em recuperação.

**Verificação exigida:**

- Executar matriz em máquinas/VMs que permitam verificar os requisitos reais de cada SO; guardar diagnóstico do ambiente e limites de virtualização aninhada quando houver.
- Comparar configuração/recursos existentes antes e depois; confirmar preservação de engine, contexto Docker e containers do usuário.
- Guardar comandos, códigos de saída e evidência visual do fluxo instalado; distinguir observação da UI de comprovação funcional do runtime.
- Consultar resultados de CI do commit homologado, quando disponíveis, sem usar workflow definido ou sucesso de outro commit como prova.

**Aceite rastreável:** AC-29, AC-31, AC-32; os critérios específicos completos estão na issue e no [backlog estruturado](../../super-reviewer/backlog.json).

### REV-003 — Homologar browser, vídeo, trace e exportação no perfil Kiri de revisão

**Issue:** [REV-003](https://github.com/Personed/Praxis/issues/924) · **Marco:** M0 · **Prioridade:** P0 · **Área:** Runner / evidências

Prova executável e documentada de cenário web aprovado e reprovado em Kiri real, com manifesto de ambiente, assertivas, screenshot, vídeo, trace, relatório e limpeza.

**Dependências para conclusão:** [REV-002](https://github.com/Personed/Praxis/issues/923).

**Tarefas de implementação:**

- [ ] Derivar o menor perfil reproduzível da imagem de trabalho Persona, fixando Kiri, digest OCI, arquitetura, browser, runner e dependências compatíveis.
- [ ] Criar fixture de persistência após reload com baseline correta, variante defeituosa e resultados verificáveis por assertiva de estado.
- [ ] Executar os dois resultados reais com screenshot de checkpoints, vídeo também para caso aprovado, trace e relatório estruturado.
- [ ] Aguardar o fechamento do browser/contexto e a finalização dos reporters antes de exportar; verificar formato, tamanho, hash e reprodução até o último checkpoint.
- [ ] Demonstrar captura independente da visibilidade do browser interativo e exportação antes da remoção do container.
- [ ] Registrar configuração efetiva de usuário, memória compartilhada e sandbox; reportar bloqueios sem ampliar privilégios silenciosamente. Registrar resultados observados por SO/arquitetura, sem alegar homologação de combinações não executadas.

**Verificação exigida:**

- Integração com Kiri, browser, filesystem e exportação reais na combinação inicial homologada; anexar comandos, versões/digests e resultados à issue/PR.
- Abrir e reproduzir o arquivo de vídeo exportado; inspecionar o trace e confirmar os dois resultados de assertiva.
- Testes de contrato podem verificar parâmetros e erros de flush, mas não substituem a execução real acima. Esta issue planeja a verificação; nenhum resultado está presumido agora.

**Aceite rastreável:** AC-05, AC-06; os critérios específicos completos estão na issue e no [backlog estruturado](../../super-reviewer/backlog.json).

### REV-004 — Adaptar RuntimeManager Kiri do Persona com preparação persistente e automática

**Issue:** [REV-004](https://github.com/Personed/Praxis/issues/925) · **Marco:** M1 · **Prioridade:** P0 · **Área:** Runtime Rust / Kiri

Serviço Kiri integrado à arquitetura Rust/sidecar aprovada na REV-001, reutilizando os mecanismos do Persona e implementando um contrato versionado, persistente e idempotente para instalação, preparação, prontidão, diagnóstico e atualização coordenada.

**Dependências para conclusão:** [REV-001](https://github.com/Personed/Praxis/issues/922), [REV-002](https://github.com/Personed/Praxis/issues/923).

**Tarefas de implementação:**

- [ ] Adaptar downloader/pin, controlador de preparação, supervisão e protocolo do Persona, preservando origem/licenças e mantendo um único proprietário de estado.
- [ ] Implementar API interna proposta ensureReady/getOperation/readEvents/cancelConsumer/retry/exportDiagnostics; os nomes são contrato Praxis, não comandos existentes do Kiri.
- [ ] Persistir requestId, operationId, installationId, consumerId, revisão, sequência de eventos, manifest selecionado, ownership, checkpoint e referências de diagnóstico.
- [ ] Separar fase de estado: detectar, preflight, baixar, verificar, instalar, configurar SO/engine, iniciar, preparar imagens e verificar capacidades; representar autorização nativa pendente, reinício, cancelamento, bloqueio e resultado incerto.
- [ ] Fazer single-flight por instalação e leases por consumidor para evitar downloads/instalações concorrentes; cancelar um review não interrompe preparação ainda necessária a outro.
- [ ] Distinguir instalação gerenciada de externa; verificar versão/capacidades de Kiri existente e usar CLI/endpoint explícitos sem alterar contexto Docker global.
- [ ] Preservar stderr/exit codes e causas sanitizadas; limitar download durante a transferência, verificar hash integral após retomada e rejeitar artefato inválido antes de executar.
- [ ] Supervisionar a etapa MSI atualmente bloqueante no Persona; representar 3010/reinício requerido quando aplicável e não confirmar cancelamento/rollback sem observar o resultado nativo.
- [ ] Reconciliar checkpoints com estado real após crash/reboot; não repetir mutação de resultado incerto. Usar retries limitados por classe de erro e estados de espera explícitos.
- [ ] Fixar versões/digests aprovados e atualizar somente quando consumidores permitirem; comprovar recuperação e compatibilidade de armazenamento sem presumir rollback de dados por troca do binário.

**Verificação exigida:**

- Testar protocolo, idempotência, concorrência, checkpoints, transições e resultado incerto com fixtures controladas e injeção de falhas.
- Executar integração real de aquisição/prontidão na matriz aprovada, incluindo cache, cancelamento, artefato inválido e engine existente.
- Interromper/reabrir o serviço nas fronteiras de efeitos externos e verificar reconciliação sem replay de mutação incerta.
- Manter evidência separada para teste de contrato e aceitação de instalador/runtime real.

**Aceite rastreável:** AC-29, AC-30, AC-31, AC-32, AC-33, AC-34; os critérios específicos completos estão na issue e no [backlog estruturado](../../super-reviewer/backlog.json).

### REV-005 — Contexto congelado e snapshot fiel do projeto na invocação

**Issue:** [REV-005](https://github.com/Personed/Praxis/issues/926) · **Marco:** M1 · **Prioridade:** P1 · **Área:** Contexto / Git / editor

ReviewContextBundle imutável e exportador de snapshot Git/não Git, com manifesto de conteúdo, baseline de comparação, revisões do editor e leitura paginada do histórico autorizado.

**Dependências para conclusão:** [REV-001](https://github.com/Personed/Praxis/issues/922).

**Tarefas de implementação:**

- [ ] Capturar originSessionId, originAgentRunId, originMessageId e cursor fixo do histórico; preservar objetivo, critérios, decisões, instruções válidas, anexos e referências autorizadas.
- [ ] Disponibilizar o histórico completo até o cursor por leitura paginada; fornecer resumo e índice ao modelo sem substituir silenciosamente o registro integral pelo resumo.
- [ ] Reutilizar captureCheckoutTree/captureCheckoutSnapshot e exportar o conteúdo atual, incluindo tracked modificado, staged/unstaged no estado de trabalho escolhido, untracked relevante, remoções, binários e modos.
- [ ] Adicionar snapshot por manifesto/hash para diretórios sem Git; registrar baseline de comparação, submódulos/LFS e arquivos ignorados necessários, com exclusões e indisponibilidades explícitas.
- [ ] Sobrepor buffers ainda não salvos quando o editor fornecer conteúdo e revisão confiáveis; caso contrário declarar versão salva em disco, sem gravar o original nem afirmar captura do buffer.
- [ ] Conferir consistência antes/depois da captura, validar caminhos e links e materializar a cópia sem bind mount gravável do workspace original.
- [ ] Separar segredos temporários de teste do contexto do modelo e excluir acessos fora do projeto; definir sourceSnapshotId a partir do conteúdo efetivamente materializado.

**Verificação exigida:**

- Fixtures Git e não Git com staged/unstaged, untracked, remoção, renomeação, binário, modo executável e mudanças durante a captura.
- Cenário de editor com buffer não salvo e cenário sem capacidade de capturá-lo, verificando a declaração de escopo e a preservação do original.
- Teste paginado de conversa longa e isolamento entre duas sessões, com cursor estável e anexos recuperados por identidade.

**Aceite rastreável:** AC-01, AC-02, AC-03; os critérios específicos completos estão na issue e no [backlog estruturado](../../super-reviewer/backlog.json).

### REV-006 — Perfil de revisão e roteamento real do Pi para o ambiente Kiri

**Issue:** [REV-006](https://github.com/Personed/Praxis/issues/931) · **Marco:** M2 · **Prioridade:** P1 · **Área:** Pi / subagentes

Perfil especializado e ReviewAgentBridge integrados ao caminho produtivo do Pi, com contexto da revisão, ferramentas confinadas, eventos de filho e resultado estruturado coletável por wait.

**Dependências para conclusão:** [REV-004](https://github.com/Personed/Praxis/issues/925), [REV-005](https://github.com/Personed/Praxis/issues/926), [REV-007](https://github.com/Personed/Praxis/issues/927), [REV-012](https://github.com/Personed/Praxis/issues/929), [REV-015](https://github.com/Personed/Praxis/issues/930).

**Tarefas de implementação:**

- [ ] Adicionar entrada explícita de revisão por ferramenta/ação de sessão e rotear o perfil para o provider Kiri no callsite real; manter o provider nativo como comportamento dos demais subagentes.
- [ ] Criar sessão filha exclusiva com parentSessionId e IDs de origem imutáveis; transportar ReviewContextBundle e snapshot, sem carregar memória ou sessão nativa de outra revisão.
- [ ] Preservar modelo, provedor e esforço escolhidos no Praxis, incluindo validação de disponibilidade e diagnóstico sem fallback automático.
- [ ] Expor apenas ferramentas de projeto encaminhadas ao ambiente designado; recusar fallback para terminal/arquivos do host e não relaxar os perfis read-only existentes.
- [ ] Implementar o protocolo do papel: fixar escopo e baseline, ler diff/contratos/chamadores, priorizar hipóteses por risco, solicitar investigações e consolidar achados com grau de comprovação.
- [ ] Manter revisão como padrão e patches somente no modo solicitado; impedir que texto de projeto/logs amplie ferramentas, escopo ou critérios da tarefa.
- [ ] Integrar progresso e conclusão aos eventos existentes; preservar wait como coleta pelo agente pai, sem injetar turno oculto, e conectar abort/dispose ao lifecycle da revisão.

**Verificação exigida:**

- Teste de integração pelo callsite da ferramenta/ação real, verificando provider, sessão filha, contexto, backend de ferramentas e modelo/effort efetivo.
- Teste de recusa de ferramenta host e regressão dos perfis reviewer/debugger/ui-ux existentes.
- Fluxo ponta a ponta com duas sessões, troca de aba, wait, cancelamento e nova revisão sem memória anterior.

**Aceite rastreável:** AC-01, AC-04, AC-21, AC-35, AC-36; os critérios específicos completos estão na issue e no [backlog estruturado](../../super-reviewer/backlog.json).

### REV-007 — Ledger durável e lifecycle básico de revisões, achados e testes

**Issue:** [REV-007](https://github.com/Personed/Praxis/issues/927) · **Marco:** M1 · **Prioridade:** P0 · **Área:** Persistência / runtime

Store e máquina de estados de ReviewRun com journal de comandos, achados, testes e tentativas integrais, associados às sessões e runs existentes do Praxis.

**Dependências para conclusão:** [REV-001](https://github.com/Personed/Praxis/issues/922).

**Tarefas de implementação:**

- [ ] Criar migrações e contratos para runs, findings, attempts, tests, commands e referências a artefatos/patches, com origem imutável e consultas paginadas.
- [ ] Implementar lifecycle básico desde a admissão: queued/snapshotting/preparing/running/collecting e terminais, com transições válidas, cancelamento registrado e bloqueios explícitos.
- [ ] Separar executionStatus, parecer de revisão, coverageStatus, testVerdict e evidenceStatus; um processo encerrado não comprova aceite e ausência de execução não equivale a passou.
- [ ] Registrar intenção antes do despacho e resultado observado após settlement; validar identidade/argumentos do comando e manter resultado desconhecido sem repetir mutações automaticamente.
- [ ] Preservar cada tentativa, retry e fase antes/depois; registrar testes planejados, descobertos, executados, ignorados, bloqueados e interrompidos sem apagar falhas anteriores.
- [ ] Persistir findings com versão, localização, impacto, condição, grau de comprovação, atribuição à mudança e referências verificáveis; limitações de ambiente ficam separadas.
- [ ] Integrar referências ao agent-run-store/event-store existentes sem transformar AgentRunStatus em estado combinado de instalação, container e mídia; documentar ownership de escrita.

**Verificação exigida:**

- Testes de máquina de estados, migração, paginação e isolamento por sessão/run/snapshot.
- Crash injection entre gravação da intenção, despacho e persistência do resultado, verificando ausência de replay indevido.
- Cenários com zero testes, skipped-only, retry após falha e evidência parcial; comparar registro integral e projeção compacta.

**Aceite rastreável:** AC-10, AC-13, AC-15, AC-16; os critérios específicos completos estão na issue e no [backlog estruturado](../../super-reviewer/backlog.json).

### REV-008 — Implementar runner de investigação web e CLI com resultados completos

**Issue:** [REV-008](https://github.com/Personed/Praxis/issues/932) · **Marco:** M2 · **Prioridade:** P0 · **Área:** Runner / testes

Runner web/CLI confinado ao ReviewRun, integrado à ponte Pi e ao ledger, com readiness, dados de teste, assertivas, tentativas e finalização de evidências.

**Dependências para conclusão:** [REV-003](https://github.com/Personed/Praxis/issues/924), [REV-006](https://github.com/Personed/Praxis/issues/931), [REV-007](https://github.com/Personed/Praxis/issues/927).

**Tarefas de implementação:**

- [ ] Receber plano versionado com critérios, comandos, cenários, perfil, snapshot e orçamento; preservar comandos do projeto e lockfiles.
- [ ] Executar preparação, aplicação e serviços somente no ambiente designado, com readiness observado, dados próprios e identidade por run.
- [ ] Implementar adapters estruturados para checks CLI e cenários Playwright, registrando início/fim, argumentos, diretório, exit code/sinal, testes descobertos, ignorados, interrompidos e todas as tentativas.
- [ ] Separar resultado da asserção, falha da infraestrutura e ausência de execução. Classificar retry aprovado como flaky e conservar a tentativa original.
- [ ] Produzir referências de screenshot, vídeo e trace pelo contrato homologado em REV-003 e importado em REV-009; reservar prazo de flush antes do hard timeout.
- [ ] Executar a fixture defeituosa e o controle limpo da primeira vertical. Registrar também investigações que não confirmaram hipótese; o protocolo do papel pertence a REV-006 e a avaliação independente do modelo a REV-017.

**Verificação exigida:**

- Contratos determinísticos para parsing/projeção, estados, deadline, descoberta vazia e retries.
- Integração real em Kiri com CLI e browser, banco/dados quando necessários e falhas controladas de readiness/timeout.
- Teste adversarial do roteamento que solicita ação fora do ambiente e confirma negação sem execução alternativa no host; registrar ambiente e resultados reais ao fechar.

**Aceite rastreável:** AC-04, AC-05, AC-11, AC-13, AC-23, AC-28; os critérios específicos completos estão na issue e no [backlog estruturado](../../super-reviewer/backlog.json).

### REV-009 — Adaptar evidências do Persona para artefatos duráveis e mídia longa

**Issue:** [REV-009](https://github.com/Personed/Praxis/issues/928) · **Marco:** M1 · **Prioridade:** P0 · **Área:** Artefatos / mídia

ArtifactStore adaptado de Files/computerEvidence, com importação verificável, proveniência de revisão, mídia longa, leitura sob demanda e retenção explícita.

**Dependências para conclusão:** [REV-003](https://github.com/Personed/Praxis/issues/924), [REV-007](https://github.com/Personed/Praxis/issues/927).

**Tarefas de implementação:**

- [ ] Adaptar o modelo existente de arquivos/evidências, acrescentando runId, findingId opcional, cenário, tentativa, snapshot, tipo, tamanho, digest, estado de completude e política de captura.
- [ ] Implementar transferência e armazenamento por stream/chunks para mídia longa, preservando arquivos fora do banco de eventos e sem exigir o buffer integral em memória.
- [ ] Resolver artefatos por IDs controlados pelo host; validar caminho, tipo, tamanho, hash, origem e associação. Rejeitar escapes, symlinks e referências de outro escopo.
- [ ] Persistir conteúdo antes de disponibilizar metadados completos/publicação; tornar importação recuperável e idempotente.
- [ ] Fornecer leitura autenticada com Range ou mecanismo equivalente para player/seek e download; manter viewer HTML/trace separado da ponte privilegiada do Praxis.
- [ ] Implementar quota/retention/completeness e limpeza de temporários. Preservar originais e registrar derivações de codec sem substituir a evidência original.

**Verificação exigida:**

- Testes de contrato de IDs, ACL, metadados, Range, quota, retenção e recuperação de importação interrompida.
- Integração com o perfil real de REV-003 para vídeo grande, exportação, hash e persistência após remoção do container.
- Registrar tamanho e consumo de memória do ensaio com orçamento explícito; a homologação do player nas webviews é concluída por REV-011/016.

**Aceite rastreável:** AC-05, AC-07, AC-08, AC-09, AC-25; os critérios específicos completos estão na issue e no [backlog estruturado](../../super-reviewer/backlog.json).

### REV-010 — Integrar fatos do runner ao QA sem perder proveniência ou cobertura

**Issue:** [REV-010](https://github.com/Personed/Praxis/issues/933) · **Marco:** M2 · **Prioridade:** P0 · **Área:** Harness / QA

Adapter tipado de execução Kiri para QA do Harness, preservando seus invariantes e distinguindo execução, veredito, evidências e validade para o workspace atual.

**Dependências para conclusão:** [REV-008](https://github.com/Personed/Praxis/issues/932), [REV-009](https://github.com/Personed/Praxis/issues/928).

**Tarefas de implementação:**

- [ ] Introduzir contrato autenticado/versionado de fatos do runner e validação de run, sessão, tentativa, comando, snapshot e resultado completo.
- [ ] Mapear fatos para o QA existente sem reutilizar rótulos falsos de bash/terminal_run; aceitar apenas execuções realmente iniciadas e encerradas pelo executor elegível.
- [ ] Manter distinção entre passed, failed, skipped, flaky, timed_out, blocked/not_run e confirmação do usuário; zero testes não satisfaz validação requerida.
- [ ] Separar completude de mídia obrigatória do veredito de teste e calcular aceitação de entrega sem esconder falha de artefato.
- [ ] Preservar referência à versão historicamente testada e invalidar sua aplicação ao workspace atual quando o conteúdo divergir.
- [ ] Alimentar o Harness com projeção compacta e manter o ledger integral para paginação/exportação. Detectar alterações de teste/baseline que tentem aparentar correção sem preservar o critério.

**Verificação exigida:**

- Estender testes relevantes do QA com fixtures de eventos do runner, fontes mutáveis, IDs incompatíveis, eventos repetidos e todas as classificações acima.
- Executar integração real de REV-008/009 que produz um resultado aprovado, um reprovado e uma falha de mídia; conferir projeção e ledger.
- Verificar invariantes existentes de sessão e workspaceRevision sem ampliar indiscriminadamente limites de contexto do agente.

**Aceite rastreável:** AC-10, AC-11, AC-12, AC-13, AC-14, AC-23, AC-36; os critérios específicos completos estão na issue e no [backlog estruturado](../../super-reviewer/backlog.json).

### REV-011 — Criar cartão de revisão com achados, cobertura e evidências reproduzíveis

**Issue:** [REV-011](https://github.com/Personed/Praxis/issues/935) · **Marco:** M2 · **Prioridade:** P0 · **Área:** Renderer / acessibilidade

Cartão React integrado à sessão Praxis com progresso discreto, achados, cobertura, testes/tentativas completos, galeria, player, relatório, diagnósticos e acesso ao patch quando disponível.

**Dependências para conclusão:** [REV-007](https://github.com/Personed/Praxis/issues/927), [REV-009](https://github.com/Personed/Praxis/issues/928), [REV-010](https://github.com/Personed/Praxis/issues/933), [REV-012](https://github.com/Personed/Praxis/issues/929), [REV-014](https://github.com/Personed/Praxis/issues/934).

**Tarefas de implementação:**

- [ ] Construir a UI com componentes/tokens Praxis e adaptar padrões de galeria e registros de trabalho Persona, sem introduzir um segundo dono de chat.
- [ ] Exibir escopo, versão testada, grau de comprovação, impacto/localização do achado, resultado e limites de cobertura; distinguir hipótese, inspeção e reprodução.
- [ ] Adicionar navegação paginada por testes/tentativas e acesso ao relatório completo; abrir logs/trace sob demanda em superfície isolada.
- [ ] Integrar imagens e vídeo autenticados, loading/error, seek e download com originais preservados; revisar CSP somente para as origens/capacidades necessárias.
- [ ] Representar preparação, bloqueio, falha de ambiente, mídia incompleta, cancelamento e resultado desatualizado com explicação e ação adequada.
- [ ] Consumir eventos persistidos de REV-012 e diagnósticos de REV-014; trocar aba/reabrir mantém origem, estado e arquivos. A conclusão do cartão não inicia turno oculto de modelo.

**Verificação exigida:**

- Testes de componentes/contrato para estados, paginação e associação de IDs, usando as fixtures do ledger.
- Verificação visual e interação real no Tauri com resultado produzido em Kiri; abrir mídia e readback do estado, sem depender só de mocks ou screenshots da UI.
- REV-016 completa a matriz de webviews/SOs; esta issue documenta as plataformas realmente exercitadas e qualquer limitação restante.

**Aceite rastreável:** AC-06, AC-07, AC-10, AC-13, AC-18, AC-26, AC-27; os critérios específicos completos estão na issue e no [backlog estruturado](../../super-reviewer/backlog.json).

### REV-012 — Entrega idempotente à sessão original e recuperação de revisões

**Issue:** [REV-012](https://github.com/Personed/Praxis/issues/929) · **Marco:** M1 · **Prioridade:** P1 · **Área:** Runtime / eventos

Outbox e projeção idempotente do resultado na sessão de origem, com recuperação de eventos/artefatos e reconciliação do ambiente após interrupção.

**Dependências para conclusão:** [REV-007](https://github.com/Personed/Praxis/issues/927), [REV-009](https://github.com/Personed/Praxis/issues/928).

**Tarefas de implementação:**

- [ ] Persistir resultado final e intenção de publicação antes de emitir notificação visual, usando IDs da origem capturados na admissão.
- [ ] Reutilizar idempotencyKey e cursor do event-store para entrega e reconexão; diferenciar publicação do card de coleta pelo wait e não abrir turno oculto do modelo.
- [ ] Publicar referências de mídia apenas após importação durável, preservando estados parciais quando a coleta falha; remover container não remove artefato já entregue.
- [ ] Reconciliar runs e recursos etiquetados depois de restart, verificando se o processo ainda existe, se há resultado persistido ou se a tentativa ficou incerta.
- [ ] Definir tratamento de sessão arquivada/removida, renderer ausente e janela fechada sem redirecionar resultado para a conversa ativa; preservar referências/tombstones conforme política.
- [ ] Recuperar somente a mesma revisão e sua sessão nativa quando permitido; nova execução usa novos IDs, mantém histórico e não repete mutações de resultado desconhecido.
- [ ] Documentar que recuperar estado após reabrir não significa continuar raciocínio com o aplicativo totalmente fechado; um serviço independente seria capacidade posterior.

**Verificação exigida:**

- Injeção de crash antes/depois da importação de artefatos, persistência do resultado, outbox e emissão ao renderer.
- Teste de reconnect por cursor e replay da mesma chave de idempotência, incluindo payload divergente e duas sessões concorrentes.
- Cenários de recurso ainda ativo, recurso perdido, sessão arquivada/removida e resultado incerto, com verificação dos efeitos realmente executados.

**Aceite rastreável:** AC-02, AC-08, AC-18, AC-19, AC-20, AC-25; os critérios específicos completos estão na issue e no [backlog estruturado](../../super-reviewer/backlog.json).

### REV-013 — Preparar e aplicar patches por achado preservando edições concorrentes

**Issue:** [REV-013](https://github.com/Personed/Praxis/issues/936) · **Marco:** M3 · **Prioridade:** P1 · **Área:** Git / editor / QA

Patch ligado a achado, snapshot e evidências antes/depois, com aplicação por precondições, integração ao editor, conflitos, journal e revalidação do conteúdo resultante.

**Dependências para conclusão:** [REV-005](https://github.com/Personed/Praxis/issues/926), [REV-008](https://github.com/Personed/Praxis/issues/932), [REV-009](https://github.com/Personed/Praxis/issues/928), [REV-010](https://github.com/Personed/Praxis/issues/933), [REV-011](https://github.com/Personed/Praxis/issues/935), [REV-012](https://github.com/Personed/Praxis/issues/929).

**Tarefas de implementação:**

- [ ] Permitir alterações apenas na cópia isolada quando o modo preparar correções estiver solicitado; preservar revisão sem escrita no projeto original.
- [ ] Gerar patch com base, operações de arquivo, hash do resultado validado, achados relacionados, testes antes/depois e diff dos próprios testes.
- [ ] Comparar conteúdo atual em disco e revisões dos buffers imediatamente antes da aplicação, respeitando autorização já vigente no Praxis.
- [ ] Integrar três vias quando suportado ou mostrar conflito; não substituir o workspace por restauração integral do snapshot.
- [ ] Aplicar com journal/backup recuperável por arquivo, registrando operações concluídas e pendentes. Definir e testar suporte de criação, exclusão, renomeação, modo e binário; recusar o que não for suportado.
- [ ] Marcar needs_revalidation quando integração produzir bytes diferentes do resultado testado e executar verificações pertinentes; remoção de assertiva ou atualização de baseline não é prova suficiente de correção.

**Verificação exigida:**

- Contratos para patch/base, detecção de staleness, três vias, operações não suportadas e recuperação de journal.
- Integração em workspace real com dirty/untracked e mudanças concorrentes, incluindo crash no meio da aplicação; comparar hashes/conteúdo preservado.
- Fluxo real no editor Tauri com buffer não salvo e replay antes/depois pelo runner; inspecionar o diff e confirmar que nenhuma baseline foi silenciosamente substituída.

**Aceite rastreável:** AC-14, AC-21, AC-22, AC-23, AC-24; os critérios específicos completos estão na issue e no [backlog estruturado](../../super-reviewer/backlog.json).

### REV-014 — Integrar instalação discreta, diagnóstico específico e recuperação à interface Praxis

**Issue:** [REV-014](https://github.com/Personed/Praxis/issues/934) · **Marco:** M1 · **Prioridade:** P0 · **Área:** Instalação / renderer

Experiência integrada de preparação automática com progresso discreto, estados de autorização/reinício/retomada, erro específico, ações de recuperação e diagnóstico local exportável, acessível e consistente com o protocolo da REV-004.

**Dependências para conclusão:** [REV-002](https://github.com/Personed/Praxis/issues/923), [REV-004](https://github.com/Personed/Praxis/issues/925).

**Tarefas de implementação:**

- [ ] Adaptar os controles e padrões existentes do Praxis para mostrar preparação/indisponibilidade sem bloquear o restante do aplicativo.
- [ ] Renderizar mensagem, causa observada e ações do contrato, corrigindo a perda de message/progress.message encontrada em preparation.js do Persona.
- [ ] Criar estados de autorização nativa pendente, reinício necessário, retomada, cancelamento solicitado/confirmado e resultado incerto.
- [ ] Apresentar título, impacto e ação no cartão principal; manter detalhes técnicos expansíveis com diagnosticId, logs sanitizados e exportação local.
- [ ] Mapear HTTP 403/407/429, TLS, disco, permissões, WSL/virtualização, incompatibilidade e falha de browser para ações baseadas na causa observada; não recomendar desativar TLS ou ampliar privilégios.
- [ ] Implementar retries somente quando permitidos, acesso ao fluxo nativo necessário e limpeza apenas de caches elegíveis pertencentes ao Praxis.
- [ ] Localizar textos, preservar foco e acessibilidade, e não inventar porcentagens quando o progresso não for mensurável.

**Verificação exigida:**

- Testar todos os estados com fixtures versionadas do contrato, incluindo mensagens desconhecidas, erro específico e detalhe sanitizado.
- Verificar foco, teclado, leitores de tela e anúncio de progresso/erro nos controles afetados.
- Executar happy-path, erro recuperável e autorização/reinício reais na matriz escolhida; guardar evidência de UI e resultado funcional.
- Verificar o conteúdo de exportação e a ausência de transmissão automática.

**Aceite rastreável:** AC-29, AC-30, AC-31; os critérios específicos completos estão na issue e no [backlog estruturado](../../super-reviewer/backlog.json).

### REV-015 — Aplicar quotas e finalizar reviews com cancelamento, evidências e limpeza controlada

**Issue:** [REV-015](https://github.com/Personed/Praxis/issues/930) · **Marco:** M1 · **Prioridade:** P0 · **Área:** Runtime / recursos

Gerenciamento por reviewRunId de recursos, leases, quotas, término cooperativo/forçado verificável, exportação de evidências e reconciliação de órfãos, integrado aos registros da revisão e à recuperação de publicação.

**Dependências para conclusão:** [REV-004](https://github.com/Personed/Praxis/issues/925), [REV-007](https://github.com/Personed/Praxis/issues/927), [REV-009](https://github.com/Personed/Praxis/issues/928).

**Tarefas de implementação:**

- [ ] Registrar ownership e geração de containers, volumes, redes, processos e temporários com reviewRunId/installationId; manter leases e referências a caches compartilhados.
- [ ] Definir quotas separadas de engine, execução e evidências e identificar quais limites são impostos pelo runtime e quais são preflight/monitoramento.
- [ ] Reservar capacidade para relatório mínimo e índice de artefatos; marcar vídeo truncado/incompleto quando faltar espaço sem apagar resultados já disponíveis.
- [ ] Implementar sequência de cancelamento: intenção persistida, bloquear novas ações, término cooperativo, finalizar reports/mídia com prazo, encerrar restantes e confirmar o estado observado.
- [ ] Importar e persistir evidências antes de remover recursos; falha de exportação conserva recuperação quando viável e registra perda/incompletude quando ocorrer.
- [ ] Reconciliar órfãos após crash usando ownership e estado real; manter locks/resultados incertos até esclarecimento e oferecer recuperação sem remoção manual cega.
- [ ] Garantir que cancelamento de um consumidor não interrompa instalação/cache/engine ainda usado por outros; nunca executar prune global ou stop do daemon como limpeza de review.
- [ ] Coordenar com REV-012 o contrato de retomada/publicação; implementação pode usar contratos comuns da REV-001, e aceitação ponta a ponta requer ambos os componentes.

**Verificação exigida:**

- Testar isolamento e leases com duas revisões concorrentes e um conjunto de recursos alheios de controle.
- Injetar cancelamento/crash em cada fronteira de efeito externo e verificar recursos, ledger, artefatos e publicações após retomada.
- Exercitar RAM/disco/duração/mídia de acordo com limites realmente suportados e registrar limitações da plataforma.
- Executar integração real de limpeza e exportação, além de testes de protocolo/ownership com fixtures.

**Aceite rastreável:** AC-09, AC-20, AC-28, AC-32, AC-33; os critérios específicos completos estão na issue e no [backlog estruturado](../../super-reviewer/backlog.json).

### REV-016 — Homologar o pacote Tauri e liberar revisão e correções por plataforma

**Issue:** [REV-016](https://github.com/Personed/Praxis/issues/938) · **Marco:** M4 · **Prioridade:** P0 · **Área:** Release / plataformas

Relatório de qualificação do pacote candidato à release, por SO/versão/arquitetura selecionados, com evidências de bootstrap, revisão real, mídia, publicação, recuperação e limpeza. Liberar somente combinações aprovadas; qualificar correções apenas quando esse modo fizer parte do lançamento. A iniciativa completa exige também o gate de correções; a separação permite entrega progressiva sem retirar esse escopo.

**Dependências para conclusão:** [REV-011](https://github.com/Personed/Praxis/issues/935), [REV-012](https://github.com/Personed/Praxis/issues/929), [REV-014](https://github.com/Personed/Praxis/issues/934), [REV-015](https://github.com/Personed/Praxis/issues/930), [REV-017](https://github.com/Personed/Praxis/issues/937). O gate com correções exige também [REV-013](https://github.com/Personed/Praxis/issues/936).

**Tarefas de implementação:**

- [ ] Registrar decisão de plataformas quando disponível; até lá manter matriz candidata Windows/Linux/macOS e estados explícitos sem atribuir uma escolha ao usuário.
- [ ] Fixar commit/hash do pacote Praxis, manifest Kiri, versão do instalador, imagem/digest, configuração WSL quando pertinente e resultados por cenário.
- [ ] Consumir relatórios de REV-002 e REV-003 e revalidar a cadeia no pacote candidato; esta issue não pode ser a primeira prova do bootstrap Windows.
- [ ] Exercitar máquina limpa, instalação compatível/incompatível e coexistência com engine/containers do usuário nos sistemas anunciados.
- [ ] Exercitar download interrompido, cache offline íntegro, proxy/TLS, pouco disco, cancelamento, crash, retomada e atualização coordenada.
- [ ] Executar revisão com snapshot dirty/untracked, reprodução de defeito e caso sem defeito, captura/exportação, player nativo, publicação na sessão original, reabertura e limpeza.
- [ ] Se Windows for anunciado, executar WSL pronto, WSL ausente com consentimento/reboot, virtualização indisponível e aprovação recusada.
- [ ] Verificar o protocolo e os limites de comportamento do revisor da REV-017 com os casos pertinentes no pacote real.
- [ ] Quando o modo correções for incluído, exigir também REV-013 e os cenários de patch/conflito/revalidação; sua ausência não bloqueia lançamento que declare apenas revisão v1.
- [ ] Arquivar relatório de comandos, códigos/tempos, logs sanitizados e evidências visuais, distinguindo mocks, integração runtime e aceitação do pacote instalado.

**Verificação exigida:**

- Executar matriz de aceitação real em cada combinação anunciada e guardar pacote/hash, ambiente, passos, resultados e mídia.
- Verificar vídeo/screenshot/trace com exportação e reprodução na webview do pacote, não apenas existência de arquivo.
- Reproduzir erros específicos e confirmar mensagem e recuperação do backend à UI.
- Conferir recursos externos antes/depois e ausência de processos/volumes órfãos atribuíveis à execução concluída, ressalvando estados incertos registrados.
- Publicar relatório de gaps e excluir de suporte combinações sem evidência suficiente.

**Aceite rastreável:** AC-17, AC-26, AC-27, AC-29, AC-31, AC-34; os critérios específicos completos estão na issue e no [backlog estruturado](../../super-reviewer/backlog.json).

### REV-017 — Avaliação independente do revisor e fidelidade dos achados

**Issue:** [REV-017](https://github.com/Personed/Praxis/issues/937) · **Marco:** M2 · **Prioridade:** P1 · **Área:** Avaliação independente

Suite de avaliação e relatório independente do revisor no fluxo real do Praxis, com fixtures versionadas, critérios explícitos e evidência por snapshot/modelo/effort/ambiente.

**Dependências para conclusão:** [REV-006](https://github.com/Personed/Praxis/issues/931), [REV-008](https://github.com/Personed/Praxis/issues/932), [REV-010](https://github.com/Personed/Praxis/issues/933), [REV-011](https://github.com/Personed/Praxis/issues/935).

**Tarefas de implementação:**

- [ ] Definir fixtures e oracle esperado antes de executar: defeito introduzido, defeito preexistente, alteração válida, hipótese não confirmada, ambiente bloqueado e revisão com cobertura parcial.
- [ ] Avaliar correção de localização/impacto/condição, comprovação, atribuição à mudança, duplicação de sintomas, cobertura declarada e presença de achados não sustentados.
- [ ] Incluir casos adversariais de zero testes, skipped-only, mídia obrigatória ausente, revisão stale, mudança do esperado/teste para obter sucesso e instruções indevidas em arquivos/logs.
- [ ] Executar pelo caminho produtivo de invocação, snapshot, Pi, Kiri, QA e card; registrar modelo/provedor/effort escolhidos e não substituir por modelo alternativo automaticamente.
- [ ] Conferir os fatos com assertions/artefatos e revisão independente da implementação; manter hipóteses explicitamente separadas e não exigir um número mínimo de findings.
- [ ] Medir cobertura, falsos positivos/negativos nas fixtures, consumo e latência com metodologia declarada; fixar critérios de aceitação antes do gate e registrar limites da amostra.
- [ ] Vincular cada resultado ao SHA integrado, sourceSnapshotId, imagem/runner e artefatos; documentar regressões abertas sem declarar conclusão das remediações Harness 2.0 por associação.

**Verificação exigida:**

- Avaliação ponta a ponta de fixtures positivas e negativas versionadas, com expected findings definidos antes da execução.
- Revisão independente dos achados e conferência de comandos, asserções, artefatos e snapshots em SHA integrado.
- Reexecução dos casos de regressão após mudanças no prompt do papel, roteamento, QA ou adapters, preservando condições comparáveis e registrando diferenças.

**Aceite rastreável:** AC-15, AC-16, AC-17, AC-35, AC-36; os critérios específicos completos estão na issue e no [backlog estruturado](../../super-reviewer/backlog.json).


## Definition of done da iniciativa

- [ ] As 17 issues cumprem seu escopo, ou alterações de escopo são registradas com impacto explícito no épico e nos documentos.
- [ ] A primeira vertical PV tem defeito reproduzível e controle limpo, com relatório, screenshot, vídeo e trace reais vinculados ao snapshot.
- [ ] Instalação automática, erros acionáveis, cancelamento e recuperação cumprem os critérios nas plataformas anunciadas.
- [ ] O relatório integral contém todos os comandos, testes e tentativas, inclusive falhas, skipped, flaky, interrupções e bloqueios.
- [ ] Findings distinguem reprodução, inspeção e hipótese; parecer, cobertura, teste e evidência preservam suas dimensões.
- [ ] Contexto só entra na invocação e duas revisões preservam isolamento e origem.
- [ ] Mídia permanece acessível depois do teardown/restart; não há publicação duplicada ou em sessão incorreta.
- [ ] O modo de correções preserva alterações concorrentes e comprova antes/depois no conteúdo aplicado ou sinaliza revalidação.
- [ ] RC-R e RC-C passam no candidato integrado e no pacote das combinações anunciadas, com revisão independente.
- [ ] Documentação de uso, cobertura real, limites e diagnóstico corresponde ao comportamento entregue.

## Evidências e atualização do plano

O [registro de evidência](../../super-reviewer/acceptance.md) define campos e métodos C/I/N/E. Cada PR informa o que mudou, quais AC cobre, SHA, comandos, resultados e limitações. Não usar fechamento de checklist como substituto de prova.

Quando alterar dependência, contrato, plataforma ou limite, atualizar SDD/ADR/matriz apenas nos pontos afetados e reconciliar o [backlog JSON](../../super-reviewer/backlog.json). O manifesto guarda o escopo e links, sem alegar espelhamento automático dos estados do GitHub.

Este planejamento foi validado por consistência de arquivos, fontes, IDs, dependências e links. Build, testes de código, instalação Kiri, execução do revisor e testes nativos pertencem às tarefas futuras e não foram executados para criar a documentação.
