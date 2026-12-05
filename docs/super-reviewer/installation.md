# Instalação automática, diagnóstico e recuperação do Kiri

Estado: **contrato de produto e implementação planejada**. Estes fluxos não estão implementados por esta PR. Consulte o [SDD](../superpowers/specs/2026-12-05-super-agente-revisor-kiri-design.md), o [plano](../superpowers/plans/2026-12-05-super-agente-revisor-kiri.md) e a [matriz de aceite](./acceptance.md).

## Experiência exigida

O Praxis prepara o ambiente básico antes do uso, de forma automática e discreta. A preparação não entrega arquivos ou histórico do projeto ao revisor. O contexto só é capturado na invocação.

No caminho suportado com pré-requisitos presentes, o usuário não abre terminal, não escolhe imagens, não configura redes e não passa por um assistente do Kiri. A interface pode mostrar “Preparando ambiente de revisão” sem interromper o trabalho.

Quando o sistema exigir elevação, virtualização, WSL ou reinício, mostrar a causa observada, o impacto e uma ação específica. A autorização nativa pertence ao sistema operacional. Preservar o progresso para retomar; não pedir repetidamente uma autorização já concedida para o mesmo escopo.

Uma impossibilidade de completar o bootstrap silencioso deve bloquear a promessa desse caminho de instalação. Não transformar uma janela externa de configuração em “instalação automática concluída”.

## Base que será adaptada

O [kiri.rs do Persona](https://github.com/Personed/Persona/blob/f0753e8b152ba6ea91cf12246134c0b7df171574/apps/desktop/src-tauri/src/kiri.rs) já contém download HTTPS, versão/hash fixos, MSI com `/qn /norestart` e detecção de readiness. Na referência analisada, o primeiro uso ainda pode abrir `kiri-win.exe` e aguardar a configuração. O retorno MSI 3010 não tem estado próprio de reinício.

O [controlador preparation.rs](https://github.com/Personed/Persona/blob/f0753e8b152ba6ea91cf12246134c0b7df171574/apps/desktop/src-tauri/src/preparation.rs) oferece identidade de operação e lifecycle. A [ponte preparation.js](https://github.com/Personed/Persona/blob/f0753e8b152ba6ea91cf12246134c0b7df171574/apps/desktop/src-tauri/preparation.js) precisa preservar o detalhe do erro até a interface.

Esses são fatos da revisão de referência, não afirmações de que o instalador já atende ao contrato do Praxis.

## Pipeline determinístico

| Etapa | Comportamento | Condição para avançar |
| --- | --- | --- |
| Descoberta | Detectar SO/arquitetura e instalações existentes | Plataforma identificada e ownership conhecido |
| Compatibilidade | Consultar versão/capacidades do Kiri encontrado | Perfil homologado ou plano explícito de aquisição |
| Preflight | Verificar requisitos, disco, rede, permissões e virtualização pertinentes | Requisitos cumpridos ou pausa tipada |
| Aquisição | Download retomável com prazo e limite | Arquivo completo no destino temporário |
| Verificação | Conferir digest e autenticidade suportada pelo pacote/canal | Artefato aprovado antes de executar |
| Instalação | Usar o mecanismo homologado da plataforma | Resultado observado; reinício tratado separadamente |
| Bootstrap | Preparar engine pelo caminho suportado | Engine identificado e endpoint acessível |
| Imagem | Baixar a imagem homologada por digest | Imagem íntegra e arquitetura correta |
| Smoke | Testar capacidades necessárias | Container, arquivos, execução e captura/exportação requeridas passam |
| Pronto | Publicar capacidades e perfil disponíveis | Readiness completo para aquele perfil |

`READY` é uma conclusão sobre capacidades, não sobre a existência do binário ou o sucesso do download. Recursos opcionais não utilizados pelo perfil não precisam bloquear a preparação; a ausência de uma capacidade solicitada precisa aparecer antes da revisão.

O engine pode ser compartilhado por produtos e sessões. A operação de instalação usa lock/lease com escopo de instalação, diferente do lock de uma ReviewRun. Duas sessões que pedem revisão ao mesmo tempo devem acompanhar a mesma preparação, sem iniciar dois instaladores.

## Estados persistentes

| Estado proposto | Significado | Retomada |
| --- | --- | --- |
| `idle` | Nenhuma operação pendente | Reavaliar preflight |
| `preparing` | Etapa determinística em andamento | Reconciliar etapa, processo e artefatos |
| `needs_system_action` | Requisito ou permissão do SO bloqueia avanço | Continuar após ação comprovada |
| `reboot_required` | Reinício necessário para concluir | Reavaliar após reinício; não executar novamente sem necessidade |
| `cancelling` | Pedido de cancelamento registrado | Aguardar resultado e coletar diagnóstico |
| `outcome_unknown` | Não foi possível confirmar o resultado da operação | Inspecionar estado real antes de repetir qualquer mutação |
| `ready` | Perfil requerido passou nos probes | Revalidar capacidades se versão/configuração mudou |
| `failed` | Falha terminal conhecida | Oferecer correção/retry conforme código |
| `cancelled` | Interrupção confirmada e recursos reconciliados | Nova operação retoma somente etapas válidas |

O protocolo é interno e proposto. Não representa flags existentes do Kiri. A implementação pode mapear estados existentes do Persona para esse contrato mantendo compatibilidade explícita.

Cada operação persiste: ID, schemaVersion, etapa, timestamps, plataforma, artefato/versão/digest, instalação gerenciada ou externa, processo/handle, prazo, pedido de cancelamento, resultado observado, causa e ação recomendada. Não persistir segredos em logs ou eventos.

Registrar intenção antes do despacho e resultado depois da observação. Após crash durante uma instalação, inspecionar o sistema antes de decidir retomar. Fechar a janela ou encerrar uma chamada IPC não comprova que um instalador do SO parou.

## Contrato de erro

Exemplo esquemático:

```json
{
  "schemaVersion": 1,
  "code": "PRX_ENV_DOWNLOAD_HTTP",
  "operationId": "installation-operation-id",
  "stage": "download_runtime",
  "summary": "Não foi possível baixar o ambiente de revisão.",
  "observedCause": "O servidor respondeu HTTP 403.",
  "impact": "A revisão aguarda a preparação do ambiente.",
  "retryable": false,
  "userAction": "Verificar a autorização da rede ou do proxy e tentar novamente.",
  "diagnosticId": "diagnostic-id"
}
```

`observedCause` contém o fato confirmado. Uma hipótese de proxy deve continuar hipótese quando só se observou HTTP 403. Preservar código/etapa/causa através de Rust, sidecar, eventos e renderer.

O cartão principal apresenta título, impacto e ação. Detalhes expansíveis mostram versão, etapa, exit code/sinal, stderr sanitizado e diagnóstico correlacionado. Exportar diagnóstico é uma ação local; não enviar logs a terceiros automaticamente.

## Catálogo inicial de falhas

Os códigos abaixo serão estabilizados em REV-001/014.

| Código proposto | Fato observado | Mensagem e ação |
| --- | --- | --- |
| `PRX_ENV_UNSUPPORTED_PLATFORM` | Combinação sem perfil homologado | Informar SO/arquitetura detectados e disponibilidade real |
| `PRX_ENV_EXISTING_INCOMPATIBLE` | Kiri existente fora da matriz | Explicar incompatibilidade e plano compatível; preservar recursos e configuração |
| `PRX_ENV_PERMISSION_REQUIRED` | Operação recusada por permissão | Explicar a etapa e abrir o mecanismo nativo suportado |
| `PRX_ENV_WSL_REQUIRED` | WSL/requisito ausente no Windows | Preparar pelo caminho homologado e registrar pausa necessária |
| `PRX_ENV_VIRTUALIZATION_UNAVAILABLE` | Virtualização requerida indisponível | Mostrar requisito e orientação correspondente; não repetir download |
| `PRX_ENV_REBOOT_REQUIRED` | Instalador/SO exige reinício | Preservar etapa, informar que o usuário escolhe quando reiniciar e retomar depois |
| `PRX_ENV_DOWNLOAD_HTTP` | HTTP 403/407/429/outro | Mostrar status; tratar autenticação de proxy, espera ou retry conforme evidência |
| `PRX_ENV_DOWNLOAD_TLS` | Falha TLS | Explicar erro de certificado/rede; preservar validação TLS |
| `PRX_ENV_INTEGRITY_FAILED` | Digest/assinatura inválido | Impedir execução, descartar download inválido e oferecer nova aquisição |
| `PRX_ENV_DISK_FULL` | Espaço insuficiente observado | Informar espaço necessário medido e limpeza limitada aos recursos próprios |
| `PRX_ENV_INSTALL_TIMEOUT` | Prazo da etapa excedido | Inspecionar processo; distinguir falha confirmada de resultado desconhecido |
| `PRX_ENV_ENGINE_UNREACHABLE` | Processo/socket não responde | Diagnóstico do endpoint e recuperação segura quando o ownership permitir |
| `PRX_ENV_IMAGE_UNAVAILABLE` | Registry/digest/arquitetura indisponível | Identificar a imagem/perfil e permitir retry sem mudar para versão arbitrária |
| `PRX_ENV_CAPABILITY_FAILED` | Probe de browser/arquivos/mídia falha | Mostrar capacidade ausente e logs; impedir falso READY |
| `PRX_REVIEW_APP_START_FAILED` | Aplicação de teste não atinge readiness | Mostrar comando/log e marcar cenários dependentes como não executados |
| `PRX_REVIEW_MEDIA_INCOMPLETE` | Vídeo/trace obrigatório não finalizou | Preservar resultado dos testes e demais evidências; informar cobertura parcial |

Erros de ambiente não se tornam findings de defeito do projeto por conveniência. Falhas de teste, evidência incompleta e infraestrutura permanecem dimensões diferentes.

## Regras por plataforma

| Plataforma candidata | Prova exigida | Referências |
| --- | --- | --- |
| Windows | MSI + bootstrap do engine em máquina limpa, com e sem requisitos presentes; elevação, 3010/reinício, retomada e cancelamento observados | [Kiri Windows](https://docs.runkiri.com/windows/) · [WSL](https://learn.microsoft.com/en-us/windows/wsl/install) |
| Linux | Distro/pacote concretos, serviço, socket, permissões e ambiente real homologados | [Kiri Linux](https://docs.runkiri.com/linux/) |
| macOS | Pacote e assinatura verificados, engine headless e efeitos do setup documentados | [Instalação](https://docs.runkiri.com/install/) · [CLI](https://docs.runkiri.com/cli/) |

SO e arquitetura do primeiro lançamento não foram escolhidos pelo usuário. REV-002 registra combinações candidatas e resultados; REV-016 libera somente as aprovadas. Não inferir suporte arm64/x64 por existir um artefato de download.

A documentação oficial do Kiri apresenta caminhos de setup distintos. No Windows, o assistente documentado não comprova uma API headless completa. Se faltar a capacidade, REV-002 deve registrar o bloqueio e um item concreto de integração/contribuição upstream, com responsável e contrato. Qualquer comando novo continua proposta até existir e ser testado.

## Instalações existentes e atualizações

- Identificar instalação gerenciada pelo Praxis versus instalação externa e registrar a decisão de reutilização.
- Usar endpoint explícito. Preservar contexto Docker, builders, volumes e containers alheios.
- Não pressupor que é possível criar um daemon Kiri independente para cada produto.
- Atualizar engine/imagens somente quando não houver execuções ativas afetadas e com lease da operação.
- Revalidar a matriz de compatibilidade após atualização.
- Testar rollback com armazenamento real; reverter binário não comprova reversão de migrações de dados.
- Limpar apenas recursos com ownership confirmado; nunca executar prune global como recuperação genérica.

O [contrato de updates do Kiri](https://docs.runkiri.com/updates/) informa efeitos no engine. A implementação deve preservar workloads alheios e tornar qualquer ação disruptiva explícita.

## Aceite do fluxo

REV-002 comprova o mecanismo disponível; REV-004 implementa o serviço; REV-014 entrega a experiência e o diagnóstico; REV-015 cobre cancelamento/quotas/limpeza; REV-016 repete os caminhos relevantes no pacote distribuído.

O conjunto mínimo inclui: máquina limpa, instalação compatível existente, instalação incompatível, sem rede, proxy, TLS inválido, download interrompido, disco insuficiente, falha de hash, falta de permissão, reinício pendente, engine lento/inacessível, cancelamento e crash em cada fronteira mutante.

Testes de protocolo simulados validam transições e propagação de mensagens. As provas de instalação e do pacote exigem ambientes reais equivalentes às combinações anunciadas, com SHA do Praxis, versão/digest Kiri, logs sanitizados e resultado observado. Documentação ou simulação isolada não concede o estado “homologado”.
