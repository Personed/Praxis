# SDD — Super Agente Revisor do Praxis com Kiri e componentes do Persona

**Versão:** 0.3 — planejamento versionado com backlog e gates de entrega  
**Data:** 05/12/2026  
**Repositórios analisados:** https://github.com/Personed/Praxis e https://github.com/Personed/Persona  
**Base factual Praxis:** commit 81d0c112013ebbb6e72229e0a267b472e9d2d0a0  
**Base de integração do planejamento:** commit 8a872da9c5b7d85f8e74fe93053819e9147d693a  
**Base Persona:** main, commit f0753e8b152ba6ea91cf12246134c0b7df171574  
**Estado:** planejamento de implementação; os módulos e contratos novos descritos aqui ainda são propostos. Nenhuma instalação Kiri ou execução do Praxis foi realizada para produzir este planejamento.

**Navegação:** [índice](../../super-reviewer/README.md) · [plano e issues](../plans/2026-12-05-super-agente-revisor-kiri.md) · [ADR](../../architecture/super-reviewer-persona-adr.md) · [matriz de aceite](../../super-reviewer/acceptance.md) · [instalação e recuperação](../../super-reviewer/installation.md)

## 1. Objetivo de produto

Adicionar um **revisor especializado sob demanda** dentro de uma sessão do Praxis. O resultado principal é um parecer com achados sustentados por evidências, prioridades, cobertura e limitações. Testes, execução da aplicação e inspeção visual são instrumentos da revisão. Correções são uma extensão opcional ligada aos achados.

Reaproveitar do Persona o runtime Kiri, o computador de trabalho, o transporte, as ferramentas e a captura/publicação de evidências. O Praxis continua dono das sessões, do modelo, da revisão e da aplicação de patches.

Ao ser chamado, o revisor recebe uma captura consistente do contexto autorizado e dos arquivos do projeto, investiga em ambiente Kiri e devolve à sessão original:

- Parecer de revisão com achados, impacto, localização, evidências e grau de comprovação.
- Relatório completo dos testes e comandos efetivamente executados.
- Resultados, falhas, bloqueios e limitações de cobertura.
- Imagens, vídeos e traces associados a cada cenário visual.
- Correções produzidas em cópia isolada, com comparação antes/depois e patch revisável.
- Estado de instalação ou diagnóstico acionável quando o ambiente não puder executar.

O Praxis prepara Kiri e o perfil básico de testes automaticamente. Preparar a infraestrutura não dá contexto de projetos ao agente. O agente recebe esse contexto somente na invocação. Uma definição persistente do papel de revisor pode existir, mas cada revisão inicia com contexto próprio, sem carregar a memória de um Bot pessoal.

### Compromisso de experiência

O usuário não precisa instalar dependências por terminal, montar containers ou configurar redes. O Praxis cuida dessas operações e apresenta apenas estados relevantes. Quando o sistema exigir autorização administrativa, habilitação de virtualização ou reinício, a interface explica a necessidade, preserva o progresso e retoma o trabalho.

A instalação inicial universalmente invisível não é uma garantia possível: WSL e permissões do sistema podem exigir interação. Essa exceção faz parte do fluxo automatizado e deve ser pequena, clara e recuperável.

## 2. Base real encontrada no repositório

A configuração de build atual usa Tauri 3, React e sidecar Node. O README ainda descreve Electron; o planejamento deve seguir os arquivos executados e a documentação de migração. As sessões e o loop Pi continuam no sidecar, embora vários serviços já tenham implementações Rust.

| Elemento observado | Consequência para a integração | Fonte |
| --- | --- | --- |
| Build Tauri, renderer React e sidecar com shim Electron | Integrar ao shell e aos contratos atuais; não criar dependência de Electron | [package.json](https://github.com/Personed/Praxis/blob/81d0c112013ebbb6e72229e0a267b472e9d2d0a0/apps/desktop/package.json) |
| Sessões Pi, filas, turnos, hooks e filhos ainda pertencem a Node | Reutilizar esse runtime e preservar uma fronteira serializável para a migração Rust | [Migração do runtime](https://github.com/Personed/Praxis/blob/81d0c112013ebbb6e72229e0a267b472e9d2d0a0/docs/architecture/agent-runtime-rust-migration.md) |
| Ferramenta task chama runtime.runSubagent diretamente | Registrar um provider Kiri exige também implementar seu roteamento efetivo | [subagent-tools.ts](https://github.com/Personed/Praxis/blob/81d0c112013ebbb6e72229e0a267b472e9d2d0a0/apps/desktop/src/main/agent/tools/subagent-tools.ts) |
| Filho é vinculado por parentSessionId, mas a chamada de prompt usa context vazio | Criar um pacote explícito de contexto e transportar suas referências | [pi-sdk-runtime.ts](https://github.com/Personed/Praxis/blob/81d0c112013ebbb6e72229e0a267b472e9d2d0a0/apps/desktop/src/main/agent/pi-sdk-runtime.ts) |
| Worktree de subagente nasce de HEAD; captura de checkout usa índice temporário | Usar captura do conteúdo atual para incluir alterações ainda não commitadas | [git-service.ts](https://github.com/Personed/Praxis/blob/81d0c112013ebbb6e72229e0a267b472e9d2d0a0/apps/desktop/src/main/git/git-service.ts) |
| QA valida sessão, execução e revisão; agrega até 20 referências a partir de até 500 eventos | Criar registro integral e produzir uma projeção compatível com o QA | [qa-evidence.ts](https://github.com/Personed/Praxis/blob/81d0c112013ebbb6e72229e0a267b472e9d2d0a0/apps/desktop/src/main/agent/harness/qa-evidence.ts) |
| Eventos aceitam chave de idempotência e cursor persistente | Reutilizar para publicação recuperável na conversa | [agent-event-store.ts](https://github.com/Personed/Praxis/blob/81d0c112013ebbb6e72229e0a267b472e9d2d0a0/apps/desktop/src/main/agent/agent-event-store.ts) |
| Deliverables são formatados como Markdown | Acrescentar referências tipadas e componentes de mídia | [deliverables.ts](https://github.com/Personed/Praxis/blob/81d0c112013ebbb6e72229e0a267b472e9d2d0a0/apps/desktop/src/main/agent/harness/response/deliverables.ts) |

A análise é de código e contratos, não de execução. A existência de módulos e testes no repositório não comprova que todos os caminhos tenham sido homologados no aplicativo distribuído.


### 2.1. Reaproveitamento concreto do Persona

O Persona contém uma base implementada para o computador de trabalho. A adaptação deve preservar seus contratos e identificar a implementação ativa de cada serviço, porque o repositório também mantém uma migração de backend.

| Componente do Persona | Base reutilizável | Adaptação para o Praxis |
| --- | --- | --- |
| [kiri.rs](https://github.com/Personed/Persona/blob/f0753e8b152ba6ea91cf12246134c0b7df171574/apps/desktop/src-tauri/src/kiri.rs) | Download HTTPS, Kiri 0.3.0 fixado, SHA-256 por arquitetura, MSI silencioso e detecção de readiness | Completar bootstrap controlado, versão compatível, estados de reinício e diagnóstico |
| [preparation.rs](https://github.com/Personed/Persona/blob/f0753e8b152ba6ea91cf12246134c0b7df171574/apps/desktop/src-tauri/src/preparation.rs) e prepare-protocol.mjs | Operações com identidade, progresso, cancelamento e término controlado | Erros tipados e experiência integrada ao Praxis |
| [computer/docker.ts](https://github.com/Personed/Persona/blob/f0753e8b152ba6ea91cf12246134c0b7df171574/packages/agent/src/computer/docker.ts) | Criação/inspeção do ambiente, comando Kiri por padrão, labels, recursos e montagem | Identidade, volume e limpeza por reviewRunId |
| [workspace.Dockerfile](https://github.com/Personed/Persona/blob/f0753e8b152ba6ea91cf12246134c0b7df171574/deploy/workspace.Dockerfile) | Desktop Linux, Chromium, Xvfb/Openbox, Cua, agent-browser e worker | Perfil derivado para revisão, ferramentas de teste e imagens homologadas |
| [computer/runtime.ts](https://github.com/Personed/Persona/blob/f0753e8b152ba6ea91cf12246134c0b7df171574/packages/agent/src/computer/runtime.ts) | Registro de intenção/resultado e proteção contra repetir ação incerta | Persistência e permissões do Praxis por revisão |
| [harness/evidence.ts](https://github.com/Personed/Persona/blob/f0753e8b152ba6ea91cf12246134c0b7df171574/packages/agent/src/harness/evidence.ts) e [files.ts](https://github.com/Personed/Persona/blob/f0753e8b152ba6ea91cf12246134c0b7df171574/packages/agent/src/files.ts) | Screenshots com origem e snapshots duráveis de arquivos | Relacionar achado, cenário, versão e artefato; acrescentar mídia longa |
| [attachments.tsx](https://github.com/Personed/Persona/blob/f0753e8b152ba6ea91cf12246134c0b7df171574/apps/web/src/features/chat/attachments.tsx) | Galeria de imagens e download | Componentes compatíveis com a UI Praxis e player de vídeo |
| [harness/sessions.ts](https://github.com/Personed/Persona/blob/f0753e8b152ba6ea91cf12246134c0b7df171574/packages/agent/src/harness/sessions.ts) | Retomada de sessão nativa | Reutilizar apenas dentro da mesma revisão; nova revisão recebe nova sessão |

O modelo atual do Persona vincula computador e volume a Bots persistentes. Para o requisito do usuário, criar o escopo **review-run**: computador lógico, volume, browser profile e contexto exclusivos. Recriar um container preservando o volume de um Bot não produz uma revisão nova e limpa.

A composição proposta mantém o Pi do Praxis como dono do raciocínio. Extrair/adaptar os serviços necessários do Persona atrás de um contrato pequeno de execução; o módulo ComputerRuntime depende de documentos, Bots e pi-durable e exige adapter. Não importar um segundo dono de conversas junto com a infraestrutura.

Na primeira integração, fixar a revisão de origem dos componentes reaproveitados e registrar adaptações e testes de contrato. Se os dois produtos consumirem o mesmo núcleo, extrair uma dependência versionada compartilhada com ownership explícito. Preservar licenças e avisos dos componentes existentes.

### 2.2. Lacunas verificadas no Persona

1. **Primeiro uso Windows ainda exige a janela do Kiri.** O instalador chama MSI com /qn e /norestart, mas ensure_ready abre kiri-win.exe quando o engine não responde e aguarda a configuração. O retorno MSI 3010 é aceito sem um estado próprio de reinício. Há diagnóstico descartado em verificações que retornam apenas booleano.
2. **A tela de preparação esconde mensagens específicas.** [preparation.js](https://github.com/Personed/Persona/blob/f0753e8b152ba6ea91cf12246134c0b7df171574/apps/desktop/src-tauri/preparation.js) usa status/phase e uma frase genérica para erro, sem renderizar a mensagem detalhada da operação. Esse é um ajuste prioritário.
3. **Captura de screenshot já existe; pipeline de vídeo não está completo nos módulos inspecionados.** computerEvidence coleta imagens; a UI oferece galeria para imagens e download para os demais arquivos. A [configuração Playwright](https://github.com/Personed/Persona/blob/f0753e8b152ba6ea91cf12246134c0b7df171574/playwright.config.ts) tem trace de falha e reporters, sem ativação de vídeo.
4. **As políticas da imagem devem ser homologadas.** A imagem de trabalho configura Chromium com --no-sandbox e --disable-dev-shm-usage. O perfil de revisão precisa de decisão explícita sobre isolamento e compatibilidade; não presumir sandbox do navegador habilitado. Essa decisão pertence à homologação do perfil, sem ampliar privilégios silenciosamente durante uma execução.
5. **Rede e imagens têm limitações próprias.** computer/docker.ts recusa a política restricted no Kiri e orienta web/none. Preservar esse comportamento. Fixação do instalador não equivale a pin de digest das imagens.
6. **A revisão de memória do Persona é outro recurso.** Ela consolida registros do Bot; o domínio de revisão de projeto descrito aqui ainda precisa ser implementado.

O [workflow de checks](https://github.com/Personed/Persona/blob/f0753e8b152ba6ea91cf12246134c0b7df171574/.github/workflows/checks.yml) contém testes reais de containers Kiri em Linux, além de testes simulados de protocolo e interface. Nesta análise não foram confirmados os resultados dos runs desse SHA. Instalação limpa Windows/macOS e testes do novo perfil precisam de aceitação própria.

## 3. Decisões de arquitetura

1. Uma invocação cria uma ReviewRun e uma sessão filha Pi com papel especializado em revisão.
2. O resultado principal é um conjunto de achados verificáveis; o plano de testes deriva dos riscos e critérios da revisão.
3. Kiri é o runtime dos containers. Cada execução recebe seu próprio ambiente, eventualmente com aplicação, banco e navegador em containers distintos.
4. O engine pode ser compartilhado e preparado previamente; contexto, processos de teste e volumes de trabalho pertencem à execução.
5. O raciocínio usa o runtime Pi, o modelo, o provedor e o nível de raciocínio selecionados no Praxis; não há substituição automática dessas escolhas. As ferramentas de projeto executam exclusivamente no ambiente designado.
6. Credenciais principais do provedor permanecem no Praxis. O container recebe o contexto e os arquivos necessários, não o controle do runtime do host.
7. A relação com a sessão original é imutável e não depende da aba aberta.
8. Todos os testes executados são registrados; a interface pode paginar os detalhes.
9. Evidências multimídia são coletadas e persistidas antes de remover os containers.
10. Aplicação de patches usa precondições de conteúdo e política já vigente no Praxis.
11. Falha de infraestrutura, resultado dos testes e integridade das evidências são dimensões diferentes.
12. A primeira versão atende workloads Linux de web, API, CLI, build e testes. Validação nativa de cada sistema exige perfis próprios.
13. A instalação usa versão homologada e processo determinístico, independente de decisões do modelo.

### Divisão de responsabilidades

| Componente proposto | Responsabilidade e propriedade do estado |
| --- | --- |
| KiriRuntimePlugin / serviço Rust | Instalação, preflight, diagnóstico, versão do engine e ciclo de vida dos recursos Kiri |
| ReviewService no sidecar | Execução lógica, snapshot/contexto, orçamento, plano, resultados e associação com as sessões existentes |
| ReviewAgentBridge / KiriSubagentProvider | Usa Pi para raciocínio e encaminha ferramentas ao sandbox designado |
| Runner no ambiente Kiri | Executa comandos e cenários, captura mídia e fornece fatos de execução |
| FindingStore / ReviewReport | Guarda achados, comprovação, cobertura e vínculo com testes e snapshots |
| ArtifactStore | Adapta captura/publicação do Persona, valida referências e controla acesso por sessão/projeto |
| QA adapter | Traduz fatos verificados do runner para os invariantes atuais do Harness |
| Cartão da execução | Exibe progresso, todos os resultados, mídia, logs e patch |

Manter um proprietário por tabela e estado. O serviço Rust não deve disputar a escrita de estados de sessão que continuam sob Node. A ponte inicial segue o padrão dos serviços já migrados, com contrato autenticado e versionado. A futura migração do runtime pode transferir a execução lógica preservando esses contratos.

Os nomes de módulos são propostos; o prefixo definitivo deve seguir a convenção do repositório. A mudança de marca dos identificadores existentes não faz parte desta funcionalidade.

## 4. Experiência dentro da sessão

A entrada pode ser um botão “Revisar com Super Agente” ou uma ferramenta review_project com escopo explícito. O escopo pode ser um diff, uma funcionalidade, arquivos selecionados ou uma revisão mais ampla.

| Modo | Comportamento |
| --- | --- |
| Revisar | Padrão: inspeciona o código e executa verificações direcionadas quando necessárias para sustentar o parecer |
| Revisão aprofundada | Amplia cobertura, cenários de falha e investigação conforme orçamento e risco |
| Revisar e preparar correções | Acrescenta patches para achados selecionados e verifica o comportamento após a mudança |

A execução deve aparecer como cartão na sessão, com progresso discreto:

1. Capturando contexto e projeto.
2. Preparando ambiente.
3. Analisando alterações e contratos.
4. Reproduzindo achados e executando verificações.
5. Preparando correções, quando aplicável.
6. Salvando evidências e concluindo o parecer.

O usuário pode continuar trabalhando, trocar de conversa, minimizar o aplicativo e cancelar a validação.

O runtime existente coleta resultados de subagentes por wait. Preservar essa semântica: o cartão pode atualizar automaticamente por eventos duráveis, enquanto o agente pai recebe o resultado estruturado via wait. A conclusão visual não deve abrir um turno de modelo oculto.

### Conteúdo do resultado

- Parecer e achados prioritários.
- Objetivo, escopo e critérios de aceite.
- Versão exata do projeto revisada.
- Ambiente e ferramentas utilizadas.
- Testes previstos, descobertos, executados e não executados.
- Cada tentativa com seu resultado.
- Evidências por cenário.
- Achados com severidade e reprodução.
- Mudanças e testes alterados.
- Limites de cobertura.
- Ações: ver evidências, ver diff, aplicar correção conforme política, executar novamente.

Exemplos de cartões na documentação devem ser identificados como exemplos; nunca apresentar imagens ilustrativas como evidência de execução.

## 5. Contexto e snapshot dos arquivos

### Contexto congelado

Criar ReviewContextBundle no instante da invocação. Incluir:

- Identificadores da sessão, mensagem e execução de origem.
- Objetivo atual e critérios de aceite.
- Instruções e restrições válidas.
- Decisões relevantes da conversa.
- Anexos e referências autorizadas.
- Histórico completo da sessão disponível por leitura paginada até um cursor fixo.
- Comandos e falhas anteriores relevantes.
- Manifesto de arquivos e referências aos snapshots.

O modelo recebe um resumo inicial e um índice. O contexto completo continua consultável no pacote, sem exigir que toda a conversa e o repositório caibam em um prompt. Registrar o cursor de origem e qualquer conteúdo omitido ou indisponível.

O pacote existe apenas para a execução autorizada. Uma invocação posterior cria novo contexto; reaproveitar imagens e caches de dependências não implica reaproveitar memória do agente.

### Conteúdo efetivamente testado

Para Git, reaproveitar captureCheckoutTree/captureCheckoutSnapshot, preservando o índice do usuário. Exportar para um volume/diretório da execução. Complementar a captura com:

- Conteúdo tracked modificado, staged e unstaged no estado de trabalho escolhido.
- Arquivos novos relevantes.
- Exclusões, renomeações, modos executáveis e arquivos binários.
- Buffers ainda não salvos, quando houver acesso confiável às revisões do editor.
- Manifesto explícito de arquivos ignorados necessários.
- Fixtures e configuração de teste.
- Identificação de submódulos/LFS e hidratação necessária.

A cópia deve refletir o conteúdo que o usuário está vendo. Arquivos não salvos são sobrepostos na cópia e identificados por revisão de buffer, sem forçar gravação do original. Enquanto isso não estiver implementado, a interface deve declarar “versão salva em disco”; não alegar que testou o buffer.

Para diretórios sem Git, criar snapshot por manifesto e hash de conteúdo.

Cópias muito grandes podem usar armazenamento deduplicado e materialização incremental. Essa otimização deve preservar a identidade do conteúdo, sem depender de bind mount gravável do projeto original.

### Consistência e exclusões

- Verificar revisões antes/depois da leitura e repetir captura se houver alteração.
- Rejeitar escapes por symlink, caminhos absolutos e colisões de nomes incompatíveis.
- Não copiar automaticamente home, credenciais de produção, perfis pessoais de navegador ou socket do runtime.
- Não usar .gitignore como único filtro de segredos: um segredo pode estar versionado.
- Registrar exclusões, em vez de esconder arquivos ausentes.
- Dados secretos necessários a testes entram por mecanismo temporário e restrito, separado do contexto do modelo.

O sourceSnapshotId deriva do conteúdo materializado. O SHA de HEAD é metadado complementar.

## 6. Contratos propostos

Os exemplos abaixo são esquemáticos e ainda não existem na API do Praxis.

### ReviewRun

    {
      "schemaVersion": 1,
      "runId": "uuid",
      "originSessionId": "session-id",
      "originAgentRunId": "agent-run-id",
      "originMessageId": "message-id",
      "childSessionId": "child-session-id",
      "workspaceId": "workspace-id",
      "mode": "review",
      "contextSnapshotId": "context-id",
      "sourceSnapshotId": "sha256:...",
      "environmentProfileId": "web-chromium-approved",
      "policySnapshotId": "policy-id",
      "executionStatus": "running",
      "reviewVerdict": "pending",
      "coverageStatus": "planned",
      "testVerdict": "not_run",
      "patchStatus": "not_requested",
      "evidenceStatus": "pending"
    }

### TestResult

    {
      "testId": "checkout-valid",
      "attemptId": "attempt-id",
      "phase": "before",
      "sourceSnapshotId": "sha256:...",
      "origin": "existing_suite",
      "framework": "playwright",
      "commandId": "command-id",
      "criterionIds": ["acceptance-1"],
      "status": "failed",
      "durationMs": 1350,
      "assertionSummary": "Resultado esperado e resultado observado",
      "artifactIds": ["screenshot-id", "video-id", "trace-id"]
    }

Usar identificadores únicos reais na implementação. Guardar também argumentos, diretório, horários, exit code, sinais, timeout e referências de logs, respeitando a proteção de segredos.

### Artifact

    {
      "artifactId": "uuid",
      "runId": "uuid",
      "testId": "checkout-valid",
      "attemptId": "attempt-id",
      "sourceSnapshotId": "sha256:...",
      "kind": "video",
      "mediaType": "video/webm",
      "sizeBytes": 123456,
      "sha256": "...",
      "completeness": "complete",
      "capturePolicyId": "synthetic-test-data",
      "storageKey": "host-controlled-relative-key"
    }

O identificador de artefato é resolvido pelo host. Caminho fornecido pelo container não concede acesso a um arquivo arbitrário do computador.

### Registros persistentes

Entidades sugeridas:

- review_runs
- review_findings
- review_attempts
- review_tests
- review_commands
- review_artifacts
- review_patches
- review_delivery_outbox

Usar referências à sessão e execução existentes. Não transformar AgentRunStatus em estado combinado de download, engine, vídeo e testes.

## 7. Ambiente de execução

### Perfil inicial

Um perfil homologado deve declarar:

- Imagem OCI e digest.
- Arquitetura e sistema.
- Versões de runtimes, package managers, browsers e runner.
- Comandos de bootstrap e readiness.
- Recursos máximos.
- Política de rede.
- Política de captura e retenção.

Usar a imagem de trabalho do Persona como base inicial do perfil de revisão e homologar uma camada com as ferramentas necessárias. O browser-service pode sustentar exploração; Playwright pode executar cenários reproduzíveis. Imagens oficiais do Playwright contêm browsers e bibliotecas de sistema; o pacote Playwright deve ser fornecido em versão compatível. A compatibilidade concreta com Kiri precisa ser exercitada. [Fonte](https://playwright.dev/docs/docker)

Usar dependências do projeto e lockfiles, sem atualizar a stack durante a validação. Quando um projeto exige versão diferente da imagem padrão, resolver para um perfil compatível ou informar bloqueio. Um único container gigante com todas as ferramentas não precisa ser a primeira entrega.

### Recursos e isolamento

- Começar com uma validação ativa e um worker de navegador; ampliar após medição.
- Definir quotas de CPU, memória, processos, disco, logs, mídia, tokens, tempo e tentativas.
- Interromper de forma controlada quando o orçamento terminar.
- Validar usuário do container, seccomp e memória compartilhada no perfil.
- Container de teste sem socket Docker/Kiri, home ou credenciais amplas do host.
- Rede e dados próprios por run, inclusive quando o mesmo projeto tem duas sessões.
- Acesso externo conforme necessidade do perfil; downloads de dependências são uma fase rastreada.
- Aplicação e banco usam dados de teste e portas dedicadas.
- Preview local com autenticação e bind em loopback, quando necessário.
- Cache de dependências separado por projeto/lockfile/arquitetura/confiança; volume de trabalho e perfil de navegador são exclusivos.

Kiri documenta controles de recursos e seccomp, mas a integração precisa comprovar os controles utilizados em cada plataforma. No Linux, os containers compartilham o kernel do host; no macOS o engine usa uma VM compartilhada. Não apresentar um container como uma VM exclusiva por tarefa. [Linux](https://docs.runkiri.com/linux/) · [Segurança](https://docs.runkiri.com/security/)

### Chamadas do agente

O ReviewAgentBridge oferece ferramentas confinadas: ler/escrever arquivos do snapshot, executar comando no ambiente, interagir com o browser de testes, consultar resultados e registrar um patch. Não expor ao filho a ferramenta genérica de terminal do host como alternativa automática.

Se a configuração da aplicação usar Dockerfile/Compose, verificar mounts, privilégios, redes e imagens antes de executar. O supervisor materializa somente recursos autorizados. Dependências externas que não puderem ser reproduzidas precisam aparecer como limitação ou bloqueio.

## 8. Revisão, reprodução e evidências

### Protocolo do revisor

O revisor começa pelo objetivo do pedido e pela mudança observada. Lê o diff e também os chamadores, invariantes, contratos e caminhos afetados. Em seguida, transforma dúvidas relevantes em investigações executáveis.

A ordem recomendada é:

1. Fixar escopo, baseline de comparação e critérios.
2. Entender comportamento esperado e alterações.
3. Identificar riscos concretos e hipóteses.
4. Priorizar reprodução e testes que distingam as hipóteses.
5. Registrar os resultados de todas as verificações feitas.
6. Consolidar achados sem duplicar sintomas da mesma causa.
7. Preparar correções apenas quando esse modo estiver solicitado.
8. Entregar parecer, evidências e lacunas de cobertura.

Comparar baseline e versão proposta quando isso for necessário para afirmar que uma regressão foi introduzida. Se não houver baseline utilizável, indicar que a origem do defeito não foi determinada.

Separar impacto de grau de comprovação. Uma hipótese de grande impacto continua sendo hipótese até obter evidência suficiente. Sugestões de estilo só entram como bloqueadoras quando violam um requisito concreto do projeto.

### Contrato de achado

    {
      "findingId": "uuid",
      "reviewRunId": "uuid",
      "sourceSnapshotId": "sha256:...",
      "title": "Descrição objetiva do problema",
      "severity": "high",
      "verification": "reproduced",
      "locations": [{"path": "src/example.ts", "startLine": 40, "endLine": 48}],
      "expectedBehavior": "Comportamento exigido",
      "observedBehavior": "Comportamento observado",
      "trigger": "Condição necessária para o defeito ocorrer",
      "impact": "Consequência prática",
      "testIds": ["scenario-id"],
      "artifactIds": ["artifact-id"],
      "introducedByChange": "unknown",
      "suggestedFix": "Direção de correção",
      "patchId": null
    }

Valores de verification: reproduced, supported_by_inspection ou hypothesis. Bloqueio de ambiente pertence à cobertura/investigação, e não automaticamente à lista de defeitos do projeto.

O parecer usa conclusões como “achados bloqueadores”, “revisão parcial” ou “sem achados bloqueadores no escopo verificado”. Uma execução sem findings não certifica ausência absoluta de bugs.

### Plano e execução

1. Relacionar critérios de aceite com testes existentes.
2. Identificar lacunas e criar testes necessários com origem registrada.
3. Preparar aplicação e serviços.
4. Esperar sinais reais de readiness.
5. Executar a versão original.
6. Registrar testes, tentativas, comandos e achados.
7. Se solicitado, corrigir na cópia isolada.
8. Executar novamente reprodução e regressões pertinentes.
9. Finalizar mídia e persistir o resultado.

Registrar todos os testes descobertos, inclusive os ignorados, bloqueados, interrompidos e instáveis. Uma suíte que encontrou zero testes não satisfaz um pedido de validação.

### Evidências por tipo de trabalho

| Trabalho | Evidência |
| --- | --- |
| Revisão estática | Achados, localizações e justificativas; indicação de ausência de execução |
| Lint, tipos, build e unitários | Comando, exit code, logs e relatório estruturado |
| API/integração | Asserções de contrato e estado, resultados e dados de teste |
| Jornada web | Capturas por checkpoint, vídeo da jornada, trace e asserções |
| Comparação visual | Esperado, obtido, diff e ambiente de renderização |
| Correção | Falha anterior, patch e execução após correção |

O vídeo demonstra a sequência visual; a validação também precisa de asserções. Um toast de sucesso pode ser acompanhado por uma verificação do estado que deveria ter sido persistido.

### Política de mídia

- Vídeo de todos os cenários interativos explicitamente solicitados.
- Screenshots dos checkpoints e falhas.
- Trace dos cenários investigados.
- Relatório completo JSON/JUnit e resumo legível.
- Captura antes/depois quando houver correção.
- Quotas e retenção explícitas, sem truncamento silencioso.

No Playwright, video:on preserva também os casos aprovados. O arquivo só fica pronto depois do fechamento do contexto do navegador; aguardar essa finalização antes da coleta. [Vídeo](https://playwright.dev/docs/videos)

O trace fornece navegação pelos eventos; o relatório do framework pode ser exportado em formatos estruturados. [Trace](https://playwright.dev/docs/trace-viewer) · [Reporters](https://playwright.dev/docs/test-reporters)

Retries permanecem no histórico: passou após falhar é instável, não uma aprovação limpa. Fixar browser, fontes, viewport, escala, locale e timezone para comparações visuais. [Retries](https://playwright.dev/docs/test-retries) · [Comparações](https://playwright.dev/docs/test-snapshots)

### Integridade e confidencialidade

Guardar metadados do supervisor fora do espaço gravável da aplicação. O supervisor atesta o despacho e os fatos observados; um relatório produzido por testes do projeto continua sendo entrada não confiável. Validar seu schema, limites e vínculo com a execução, preservar sua origem e distinguir asserções do projeto de verificações independentes do revisor. Conferir existência, tamanho, formato, digest e associação de cada arquivo. Hash comprova integridade dos bytes armazenados; não comprova que os testes cobriram todo o comportamento.

Usar dados sintéticos e política de captura. Logs redigidos não protegem automaticamente cookies, DOM, screenshots ou traces. Visualizadores HTML/trace devem ser isolados da ponte privilegiada do Praxis.

Manter mídia fora do banco de eventos, com referências no SQLite e carregamento sob demanda. Validar busca temporal, suporte a Range e reprodução nas webviews reais. Quando necessário, criar uma derivação compatível e preservar o original.

## 9. Integração com QA e entrega

O QA atual reconhece determinadas ferramentas e revisões do workspace. Acrescentar um adaptador de proveniência para os resultados Kiri, em vez de rotular artificialmente a execução como bash.

O adaptador deve verificar:

- Sessão, execução e tentativa.
- Comando iniciado e concluído pelo executor.
- Snapshot no início e no fim.
- Quantidade de testes e status de cada um.
- Completude do resultado.
- Artefatos obrigatórios.
- Correspondência entre o escopo testado e os critérios.

Manter a invalidação por alterações posteriores. Um snapshot pode ter passado enquanto a versão atualmente aberta já diverge. A interface deve dizer qual versão foi validada.

A projeção compacta alimenta o Harness; o registro integral alimenta o cartão e exportações. Não aumentar indiscriminadamente os limites do histórico do agente para armazenar toda a mídia.

### Dimensões de estado

| Dimensão | Exemplos |
| --- | --- |
| Execução | queued, snapshotting, preparing, running, collecting, completed, cancelled, blocked, infrastructure_failed |
| Parecer de revisão | pending, blocking_findings, no_blocking_findings_in_scope, inconclusive |
| Cobertura | planned, complete_for_declared_scope, partial, blocked |
| Resultado dos testes | passed, failed, inconclusive, not_run |
| Evidências | pending, complete, incomplete |
| Aplicação do patch | not_requested, available, applied, conflict, needs_revalidation |

Uma revisão pode ter cobertura parcial e achados bloqueadores ao mesmo tempo; preservar essas duas dimensões. Testes podem passar com evidência obrigatória incompleta. A execução não deve ser apresentada como entrega plenamente aceita nesse caso.

## 10. Correções e aplicação

O modo “Revisar e preparar correções” autoriza alterações na cópia de trabalho do agente. A aplicação ao workspace segue a autorização já existente no Praxis.

Cada patch inclui:

- Snapshot base.
- Conteúdo corrigido ou operações de diff.
- Arquivos criados, removidos, renomeados e modificados.
- Metadados de binários e modos quando aplicável.
- Referências às execuções antes/depois.
- Mudanças nos próprios testes.
- Hash do resultado validado.

Antes de aplicar, comparar conteúdo e revisões dos buffers. Se o usuário modificou arquivos, realizar integração de três vias quando segura ou apresentar conflito. A integração pode criar uma versão nova que precisa de revalidação.

Aplicar com journal/backup e recuperação por arquivo. Evitar prometer atomicidade completa de múltiplos arquivos em qualquer filesystem. Não executar uma restauração integral do snapshot para importar apenas a correção.

A baseline visual e os critérios solicitados são explícitos. Atualizar uma imagem esperada ou remover uma asserção não transforma automaticamente uma falha em correção comprovada.

## 11. Instalação e configuração automáticas

Adaptar um RuntimeManager determinístico a partir do instalador, controlador de preparação e protocolos já presentes no Persona. Preservar as funções comprovadas e fechar as lacunas do primeiro uso e dos diagnósticos. O modelo não deve improvisar instalação em cada chamada.

### Etapas

1. Detectar SO, versão, arquitetura e ambiente.
2. Descobrir Kiri existente e sua compatibilidade.
3. Verificar requisitos, permissões, armazenamento, rede e virtualização quando aplicável.
4. Selecionar o artefato homologado para a plataforma.
5. Baixar com progresso interno e retomada.
6. Verificar integridade e autenticidade conforme o canal e o pacote.
7. Instalar/configurar pelo mecanismo suportado.
8. Iniciar ou conectar ao engine por endpoint explícito.
9. Preparar a imagem base homologada.
10. Executar um teste pequeno de container, rede, arquivos, navegador e exportação de mídia.
11. Marcar READY apenas após as capacidades necessárias passarem.

O instalador do Persona é a primeira base para o Kiri. O download de modelos do Praxis também oferece padrões de arquivo parcial, hash e retomada que podem complementar essa integração. [model-download.ts](https://github.com/Personed/Praxis/blob/81d0c112013ebbb6e72229e0a267b472e9d2d0a0/apps/desktop/src/main/local-models/model-download.ts)

### Comportamento por plataforma

| Plataforma | Integração a homologar |
| --- | --- |
| macOS | Instalação assinada/notarizada; daemon headless; conexão explícita ao socket; setup mínimo sem DNS/CA globais desnecessários |
| Windows | MSI e bootstrap WSL/distro/engine; operação silenciosa quando os pré-requisitos estão presentes; retomada após aprovação administrativa/reinício |
| Linux | Pacote/serviço suportado para a distro; instalação administrativa quando necessária; acesso controlado ao socket; coexistência com engines existentes |

As flags de setup documentadas variam por plataforma. No macOS há opções para omitir domínios, agente de login e alterações de perfil. O setup pode modificar contexto e builder; seus efeitos precisam ser homologados. [CLI](https://docs.runkiri.com/cli/)

No Windows, a documentação descreve primeiro uso com assistente, WSL e distro. Um MSI instalado silenciosamente não comprova que todas as etapas seguintes sejam headless. A prova do bootstrap integral é um gate inicial para disponibilizar Windows. M0 registra o resultado e os bloqueadores; uma lacuna Windows não impede provar a primeira vertical em uma combinação Linux ou macOS declarada. Se a versão homologada não expuser uma entrada adequada, planejar uma contribuição/integração explícita de bootstrap headless ao Kiri, com contrato e manutenção próprios. Qualquer nome de comando novo será uma proposta, não uma capacidade já disponível. [Windows](https://docs.runkiri.com/windows/)

A instalação de WSL pode exigir privilégio administrativo e reinício. [Microsoft WSL](https://learn.microsoft.com/en-us/windows/wsl/install)

No Linux, a documentação oferece pacotes e serviço systemd; não inferir suporte de instalação idêntico para toda distribuição, AppImage ou ambiente imutável. [Linux](https://docs.runkiri.com/linux/)

### Engines existentes, atualização e diagnóstico

Distinguir instalação gerenciada pelo Praxis de instalação existente do usuário. Reutilizar versão compatível preservando configuração e recursos alheios. Evitar mudar o contexto Docker global. Instâncias Kiri completamente independentes lado a lado não estão assumidas nesta proposta.

Fixar engine e imagens homologadas. Atualizar fora das execuções ativas e testar rollback com o armazenamento real. Trocar binário não garante reversão de migrações de dados. [Atualizações Kiri](https://docs.runkiri.com/updates/)

A documentação oferece doctor em JSON e status do engine. Usar seus fatos, complementados pelos testes necessários ao Praxis; falhas em recursos opcionais não devem bloquear uma funcionalidade que não os utiliza. [CLI](https://docs.runkiri.com/cli/)

Há divergência entre páginas de instalação e notas de release sobre assinatura do MSI Windows. Verificar o artefato homologado na integração; não assumir que documentação divergente comprova sua assinatura.

Não considerar download íntegro, pacote instalado e ambiente pronto como a mesma etapa.

## 12. Mensagens de erro e recuperação

Modelo de erro proposto:

    {
      "code": "PRX_ENV_DOWNLOAD_HTTP",
      "stage": "download_runtime",
      "summary": "O servidor recusou o download do ambiente",
      "observedCause": "HTTP 403",
      "retryable": false,
      "userAction": "Verificar proxy ou autorização da rede",
      "technicalDetailsRef": "diagnostic-id"
    }

Exibir causa comprovada separada de hipóteses. Um HTTP 403 confirma recusa; não prova sozinho se foi proxy, autenticação ou restrição do servidor.

| Situação | Mensagem/ação esperada |
| --- | --- |
| WSL ausente | Explicar a preparação e iniciar o fluxo nativo necessário |
| Reinício pendente | Salvar progresso e retomar depois; reinício em momento escolhido pelo usuário |
| Virtualização indisponível | Explicar requisito e passos adequados ao equipamento; não repetir downloads |
| Permissão negada | Mostrar operação bloqueada e autorização necessária |
| Download interrompido | Retomar ou repetir com limite |
| HTTP 403/407/429 ou TLS | Identificar servidor/status e orientar rede, proxy, autenticação ou espera conforme o caso |
| Integridade/assinatura inválida | Descartar o artefato e impedir execução; apresentar diagnóstico |
| Disco cheio | Informar necessidade observada e oferecer limpeza apenas de recursos pertencentes ao Praxis |
| Engine inacessível | Diagnosticar processo/socket e tentar recuperação quando segura |
| Browser incompatível | Informar perfil não suportado e preservar logs; não ampliar privilégios automaticamente |
| Aplicação não iniciou | Mostrar comando, log e motivo; testes dependentes ficam não executados |
| Vídeo incompleto | Manter testes e evidências existentes, marcar mídia ausente/incompleta e oferecer nova execução |

A tela principal precisa conter título, impacto e ação. Logs técnicos ficam expansíveis e exportáveis. Exportação local não envia dados automaticamente a terceiros.

## 13. Durabilidade, cancelamento e limpeza

Persistir eventos com sequência e idempotência. Resultado final e intenção de publicação devem ser gravados antes da notificação visual. Reconciliar depois de reinício e evitar duplicar cartões.

Não prometer execução exatamente uma vez. Após crash, identificar se o comando continua ativo ou se precisa de nova tentativa. Tentativas novas recebem IDs e preservam as antigas.

Cada ambiente usa labels com runId e proprietário. A limpeza remove apenas recursos do Praxis relacionados à execução, respeitando referências a caches compartilhados.

Cancelamento:

1. Registrar intenção.
2. Parar novas ações do agente.
3. Solicitar término cooperativo.
4. Reservar prazo para finalizar browser, reports e mídia.
5. Encerrar processos restantes.
6. Importar evidências completas/parciais e liberar recursos.
7. Confirmar estado final.

A aplicação pode recuperar resultados após reabrir. Continuar raciocínio enquanto o Praxis inteiro está fechado exigiria um serviço independente e deve ser uma decisão de produto posterior; a primeira versão pode interromper com segurança e recuperar o estado.

Retenção deve ser configurável. Remover o container não remove a evidência já entregue. Limpeza por prazo/tamanho deve respeitar itens fixados e comunicar a indisponibilidade de artefatos expirados.

## 14. Limites de cobertura

O primeiro perfil Linux pode testar web, APIs, CLI, código Rust/Node e integração compatível com Linux. O suporte a um projeto específico depende de suas dependências e capacidades.

Para o próprio Praxis, separar:

1. Unitários e contratos com Vitest/Cargo.
2. Renderer/serviços em ambiente de teste.
3. Aplicativo Tauri instalado no SO real.

Testar o renderer em Chromium não comprova WebView2, WKWebView, WebKitGTK, IPC nativo, instalação, permissões, tray, áudio/vídeo e comportamento do pacote distribuído.

A gravação do navegador interativo existente não substitui a captura do runner. A implementação de remote-view liga o screencast à visibilidade da view. A gravação de QA deve continuar independente de qual aba está visível. [remote-view.ts](https://github.com/Personed/Praxis/blob/81d0c112013ebbb6e72229e0a267b472e9d2d0a0/apps/desktop/src/sidecar/remote-view.ts)

Não relaxar o catálogo de CDP do navegador pessoal para acomodar Playwright. O runner usa browser próprio, dados e política da execução. [ADR SEC-03](https://github.com/Personed/Praxis/blob/81d0c112013ebbb6e72229e0a267b472e9d2d0a0/docs/architecture/sec-03-cdp-contract-adr.md)

## 15. Plano de implementação e backlog

O [plano de execução](../plans/2026-12-05-super-agente-revisor-kiri.md) mantém a ordem de trabalho, as dependências e os links das 17 issues técnicas. O [manifesto do backlog](../../super-reviewer/backlog.json) permite consultar a mesma decomposição de forma estruturada. O estado operacional de cada item é mantido na sua issue.

| Marco | Resultado | Pacotes |
| --- | --- | --- |
| M0 — Contratos e viabilidade | Reaproveitamento documentado, bootstrap real e captura demonstrados | REV-001, REV-002, REV-003 |
| M1 — Fundação durável e preparação | Contexto/snapshot, instalação, ledger, mídia, recuperação, quotas e cancelamento | REV-004, REV-005, REV-007, REV-009, REV-012, REV-014, REV-015 |
| M2 — Primeira revisão completa | Ponte Pi, investigação, QA, cartão e avaliação do parecer | REV-006, REV-008, REV-010, REV-011, REV-017 |
| M3 — Correções vinculadas | Patch antes/depois com precondições e integração ao editor | REV-013 |
| M4 — Pacote e liberação | Aceite nas combinações de SO/arquitetura anunciadas | REV-016 |

A ordem numérica dos IDs não é a ordem de implementação. Contratos e desenho podem avançar em paralelo; os gates indicam o que precisa estar demonstrado para concluir a entrega. Recuperação, orçamento, cancelamento e preparação automática fazem parte da fundação.

A primeira vertical (PV, em M2) é uma fatia interna completa de revisão. Em M4, RC-R qualifica a revisão no pacote instalado e RC-C qualifica também a aplicação de correções, que depende de M3. A entrega integral inclui ambos os gates de M4. [Matriz de aceite](../../super-reviewer/acceptance.md)

A expansão para outros browsers/stacks, paralelismo e execução nativa especializada entra após o aceite da base. Não há promessa de prazo ou de suporte de uma plataforma antes da homologação.

## 16. Critérios de aceite do recurso

- O objetivo principal é a revisão: achados, evidências, cobertura e parecer.
- O agente não recebe contexto antes de uma invocação.
- Uma nova revisão não herda memória, cookies ou sessão nativa de um Bot persistente do Persona.
- Cada achado informa impacto, condição, localização, versão e grau de comprovação.
- Uma execução usa o contexto e o conteúdo capturados daquela sessão.
- O ambiente reproduz o estado não commitado prometido pela interface.
- Todas as ferramentas de projeto do filho executam no ambiente designado.
- Dois runs não compartilham arquivos de trabalho, browser profile ou dados de teste.
- A sessão de origem recebe progresso e conclusão mesmo após troca de aba.
- O relatório contém todos os testes executados e todas as tentativas.
- Não houve teste é distinto de passou.
- Falha de instalação não vira falha de asserção.
- Vídeo obrigatório ausente impede conclusão sem ressalva.
- Conteúdo de mídia é real, reproduzível e associado ao snapshot.
- O container pode ser removido sem quebrar a evidência já entregue.
- O patch é comparado com a revisão atual e preserva alterações concorrentes.
- Reinício reconcilia estado e não duplica a publicação.
- Cancelamento encerra processos e preserva resultados disponíveis.
- Atualização do engine não interrompe deliberadamente um run ativo.
- Instalação existente do usuário é preservada.
- Requisitos administrativos e reinício são explicados com retomada.
- O pacote distribuído é testado nos sistemas declarados.
- Nenhum relatório afirma cobertura nativa fora do ambiente realmente executado.

## 17. Riscos e decisões em aberto

| Ponto | Tratamento |
| --- | --- |
| Sistemas do primeiro lançamento ainda não confirmados pelo usuário | Planejar Windows/Linux/macOS e liberar somente o conjunto homologado |
| Bootstrap Windows integral sem UI ainda não comprovado | Investigar em M0; gate obrigatório para disponibilizar Windows |
| Compatibilidade real de Playwright/Kiri e sandbox | Teste de integração por versão/arquitetura |
| Mudanças de Kiri e armazenamento | Versão homologada, janela de atualização e recuperação testada |
| Migrações ativas nos dois projetos | Extrair a implementação identificada, manter um único dono de sessões e preservar contratos |
| Snapshot de buffers e arquivos ignorados | Contrato do editor e manifesto de exclusões |
| Mídia grande e codecs | Quotas, carregamento sob demanda e homologação de webviews |
| Projetos que exigem SO nativo, GPU ou hardware | Perfil especializado e cobertura explícita |

## 18. Primeiro marco recomendado

Uma chamada real “revise esta alteração” captura o contexto e uma mudança não commitada, usa o computador Kiri derivado do Persona, identifica e reproduz um defeito, salva screenshot e vídeo, entrega um achado com localização/impacto/evidência na sessão original e preserva o registro após reabertura do Praxis. Um controle sem defeito verifica, naquele cenário, que o revisor não inventa achados e declara corretamente a cobertura. A avaliação ampliada de REV-017 mede falsos positivos e negativos em um corpus com critérios congelados; um caso limpo isolado não prova ausência geral de falsos positivos.

Esse marco comprova a cadeia do revisor: contexto → snapshot → investigação → achado → evidência → sessão de origem. Correções opcionais e novas stacks se apoiam nessa base.
