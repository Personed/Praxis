# Super Agente Revisor do Praxis

**Planejamento publicado em 2026-12-05. Meta de entrega: 19/12/2026. Implementação e homologação ainda pendentes.**

**[Acompanhar o épico](https://github.com/Personed/Praxis/issues/921)** · **[Plano e 17 issues](../superpowers/plans/2026-12-05-super-agente-revisor-kiri.md)**

## Objetivo

Revisar mudanças ou funcionalidades sob demanda, com contexto recebido somente na invocação. O agente investiga em um ambiente Kiri próprio, devolve achados sustentados, todos os testes/tentativas e evidências reais à sessão que o chamou. Correções, quando solicitadas, são preparadas e verificadas na cópia isolada e aplicadas conforme a política já vigente no Praxis.

O Praxis prepara o Kiri automaticamente e de forma discreta. Se um requisito do sistema ou uma falha impedir o avanço, a interface mostra o que foi observado, o impacto e como resolver, preservando o progresso.

## Documentos

| Documento | Conteúdo |
| --- | --- |
| [SDD / especificação](../superpowers/specs/2026-12-05-super-agente-revisor-kiri-design.md) | Produto, arquitetura, contratos, contexto, revisão, testes, mídia e correções |
| [Plano de implementação](../superpowers/plans/2026-12-05-super-agente-revisor-kiri.md) | 5 marcos, 17 pacotes, 121 tarefas, dependências e links das issues |
| [ADR Persona/Praxis](../architecture/super-reviewer-persona-adr.md) | Reaproveitamento, ownership e fronteiras de integração |
| [Matriz de aceite](./acceptance.md) | 36 critérios AC, primeira vertical, avaliação e gates do pacote |
| [Instalação e recuperação](./installation.md) | Pipeline automático, estados, erros, retomada e coexistência |
| [Backlog estruturado](./backlog.json) | Escopo, tarefas, critérios, fontes e links em JSON |

## Fluxo da revisão

```mermaid
sequenceDiagram
    participant S as Sessão de origem
    participant P as Supervisor Praxis
    participant R as Revisor Pi
    participant K as Ambiente Kiri
    S->>P: Invocar revisão e escopo
    P->>P: Congelar contexto e arquivos
    P->>K: Preparar ambiente próprio
    P->>R: Criar sessão filha com contexto
    R->>K: Inspecionar, reproduzir e testar
    K-->>P: Fatos de execução e artefatos
    R-->>P: Achados e parecer
    P->>P: Persistir relatório, mídia e outbox
    P-->>S: Atualizar cartão na origem
    S->>P: Consultar resultado e patch
```

A origem não depende da aba ativa. A infraestrutura pode permanecer pronta, mas conversa, volume de trabalho e browser profile são exclusivos da revisão. O cartão usa eventos; o agente pai coleta o resultado por `wait`.

## Marcos

| Marco | Resultado |
| --- | --- |
| M0 | Contratos, inventário Persona, viabilidade de bootstrap e mídia |
| M1 | Preparação automática e base durável: contexto, execução, evidências, recuperação e cancelamento |
| M2 | Primeira revisão completa na sessão, com avaliação de achados |
| M3 | Correções com antes/depois, conflitos e revalidação |
| M4 | Empacotamento e qualificação do pacote por SO/arquitetura, executada pelos agentes em SO nativo, sem assinatura |

O foco inicial é um perfil de workloads Linux para web/API/CLI. Isso descreve o ambiente testado, não o conjunto de sistemas em que o aplicativo Praxis será liberado.

## Execução até 19/12/2026

- Meta de entrega: 19/12/2026. Escopo da meta: M0–M2 completos; M3 se der; M4 com empacotamento e qualificação pelos agentes, sem assinatura.
- Execução por agentes de IA autônomos que conversam entre si o tempo todo: 1 coordenador (dono dos contratos, do backlog e dos merges) + 4 construtores.
- 6º agente (modelo frontier) a partir de ~07/12, quando o limite do Devin retornar, como reforço de qualidade/entregas.
- Gabriel revisa somente no final, para ajustes.
- Sem assinatura em nada.
- Tudo que bloquear pode ser removido do escopo, com a remoção registrada no épico e nos documentos.
- Qualificação por SO (M4): cada agente roda em um SO nativo diferente, cobrindo Windows, Linux e macOS; os gates RC-R/RC-C continuam valendo, executados em SO nativo e sem assinatura.

## Decisões registradas

- Reaproveitar serviços Kiri/computador/ferramentas/evidências do Persona, com revisão de origem e adaptações documentadas.
- Manter Pi, sessões, modelo/provedor/esforço e política de autorização no Praxis.
- Usar snapshots do conteúdo realmente revisado, incluindo mudanças não commitadas e o escopo de buffers prometido pela interface.
- Preservar todos os testes e tentativas num ledger integral; a projeção compacta do QA não é o relatório completo.
- Separar parecer, cobertura, execução, testes e completude da evidência.
- Persistir mídia antes do teardown e publicar idempotentemente na sessão original.
- Incluir correções no escopo integral, com gate próprio além da revisão inicial.

## Plataformas e prova de prontidão

| Alvo candidato | Estado neste planejamento |
| --- | --- |
| Windows | A qualificar pelos agentes em Windows nativo; bootstrap completo e retomada são gates para sua liberação; assinatura não exigida |
| Linux | A qualificar pelos agentes em Linux nativo, por distro/mecanismo de pacote/arquitetura; assinatura não exigida |
| macOS | A qualificar pelos agentes em macOS nativo, por versão/arquitetura e setup suportado; assinatura não exigida |
| Outros workloads/browsers/perfis nativos | Expansão posterior à base comprovada |

Nenhum alvo é declarado homologado por este documento. Os sistemas do primeiro lançamento não foram escolhidos pelo usuário. A qualificação é executada pelos próprios agentes, cada um em um SO nativo diferente (Windows, Linux e macOS), sem assinatura de pacotes. Instalar um MSI silencioso ou executar o renderer em Chromium não comprova readiness completo nem compatibilidade nativa.

## Como começar

Começar por [REV-001](https://github.com/Personed/Praxis/issues/922), reconciliando o inventário e os contratos com o código atual. Em seguida, executar as provas [REV-002](https://github.com/Personed/Praxis/issues/923) e [REV-003](https://github.com/Personed/Praxis/issues/924), enquanto contexto e ledger avançam pelas dependências do plano.

As issues mantêm o estado de implementação. Atualizar os documentos quando decisões ou escopo mudarem. As frentes relacionadas do [Harness 2.0](../harness-production-consolidation.md) preservam seus próprios gates e evidências.
