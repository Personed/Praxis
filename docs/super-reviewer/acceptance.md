# Matriz de aceite — Super Agente Revisor

Data: 2026-12-05. Estado de todos os critérios nesta publicação: **planejado, sem evidência de execução do recurso**.

[Índice](./README.md) · [plano e issues](../superpowers/plans/2026-12-05-super-agente-revisor-kiri.md) · [SDD](../superpowers/specs/2026-12-05-super-agente-revisor-kiri-design.md) · [instalação](./installation.md)

## Gates e método

| Gate | Alcance |
| --- | --- |
| M0 | Viabilidade dos contratos, bootstrap e captura no perfil candidato |
| PV / M2 | Primeira revisão completa em uma combinação declarada: contexto, snapshot, Kiri, achados, testes, mídia e entrega recuperável |
| RC-R / M4 | Candidato de revisão no pacote instalado de cada combinação anunciada; todos os critérios aplicáveis à revisão |
| RC-C / M4 | Candidato com correções: RC-R mais REV-013 e os critérios de patch |

“RC” nas linhas abaixo aplica-se aos dois candidatos quando o comportamento faz parte do escopo. RC-C é adicional para correções. M3 e RC-C continuam no escopo da entrega integral da iniciativa; RC-R permite avaliar e liberar primeiro o modo de revisão se isso for decidido durante a implementação.

| Método | O que comprova |
| --- | --- |
| C — contrato/unidade | Lógica determinística e falhas injetadas com fakes nas fronteiras |
| I — integração real | Kiri, processos, rede pertinente, browser, arquivos e coleta reais |
| N — aplicação nativa | Pacote Tauri instalado, interação e readback na webview/SO da combinação declarada |
| E — avaliação do revisor | Modelo real selecionado, corpus e rubrica congelados, comparação com resultados esperados |

C não substitui I, N ou E. A falta de ambiente, credencial de inferência ou capacidade necessária resulta em **bloqueado**, com motivo. Uma definição de workflow, screenshot de mock ou resultado de outro SHA não é evidência de aprovação do candidato.

## Critérios rastreáveis

| ID | Critério observável | Gate / método | Pacote principal |
| --- | --- | --- | --- |
| AC-01 | Preparar Kiri não envia conteúdo de projetos ao modelo; cada revisão começa com sessão/contexto próprios. Verificar com marcadores sintéticos e logs da fronteira de dispatch. | PV: C + I | REV-005/006 |
| AC-02 | Contexto usa cursor congelado e origem persistida; mensagem enviada depois da invocação não entra silenciosamente na mesma revisão. | PV: C + I | REV-005/012 |
| AC-03 | Snapshot inclui dirty/untracked prometidos, registra exclusões e tem hash do conteúdo materializado. Índice e arquivos originais permanecem intactos. Buffers são capturados por revisão ou claramente excluídos como versão salva em disco. | PV: I; buffers RC: N | REV-005 |
| AC-04 | Todas as ferramentas de projeto do filho atingem seu ambiente; dois runs não veem arquivos, perfil de browser ou dados de teste um do outro. Negação não cai no terminal do host. | PV: C + I | REV-006/008 |
| AC-05 | Cenário web aprovado e reprovado produzem assertivas, screenshot, vídeo finalizado, trace e resultado estruturado vinculados à tentativa/snapshot. Vídeo reproduz até o último checkpoint. | PV: I | REV-003/008/009 |
| AC-06 | Trocar de conversa, minimizar ou ocultar o browser interativo não interrompe a captura do runner. | PV: N + I | REV-003/011 |
| AC-07 | Arquivo de mídia maior que 10 MiB percorre captura, exportação, armazenamento, reprodução e download. Há streaming/Range ou mecanismo equivalente testado, sem depender do limite legado do Persona nem de carregar o vídeo inteiro em memória. | RC: I + N | REV-009/011 |
| AC-08 | Após a remoção dos containers e reinício do Praxis, imagens, vídeo e relatório entregues (mais patch quando habilitado) continuam acessíveis e preservam os hashes originais. | PV: I + N | REV-009/012 |
| AC-09 | Quota, erro de coleta e interrupção produzem evidência incomplete com motivo e preservam as partes utilizáveis; nunca anunciam mídia completa ausente. | RC: C + I | REV-009/015 |
| AC-10 | Mais de 500 eventos e mais de 20 referências permanecem no registro integral; paginação/exportação enumeram todos os testes/tentativas exatamente uma vez. A projeção compacta do Harness não trunca o relatório integral. | RC: C + I | REV-007/010/011 |
| AC-11 | Zero testes, apenas skipped, timeout, falha de bootstrap e retry que passa geram estados distintos. Retry aprovado permanece flaky; nenhum desses casos vira aprovação limpa indevida. | PV: C + I | REV-008/010 |
| AC-12 | Fatos Kiri entram por evento tipado do runner; texto do modelo ou evento forjado não pode fabricar uma execução elegível. Não rotular Kiri artificialmente como bash/terminal_run. | PV: C + I | REV-010 |
| AC-13 | Falha de infraestrutura, parecer, cobertura, resultado de teste e completude da evidência são consultáveis separadamente; cobertura parcial pode coexistir com achado bloqueador. Teste aprovado com vídeo obrigatório perdido não satisfaz entrega completa. | PV: C + I | REV-007/010/011 |
| AC-14 | Alterar o projeto após o snapshot mantém o resultado histórico e marca sua relação com a versão atual como desatualizada; não transfere passing para bytes que não foram testados. | PV: C + I | REV-010/013 |
| AC-15 | Cada achado tem versão, localização, comportamento esperado/observado, condição e impacto. reproduced exige reprodução referenciada; inspeção e hipótese permanecem explicitamente diferentes. | PV: C + E | REV-007/017 |
| AC-16 | Alegar regressão introduzida exige baseline utilizável e comparação pertinente; baseline indisponível resulta em introducedByChange=unknown. Falha de ambiente não vira automaticamente defeito do projeto. | PV: C + E | REV-007/017 |
| AC-17 | Avaliação congelada inclui defeitos reais e controles limpos. Reporta achados corretos, falsos bloqueadores, omissões e bloqueios, com modelo/prompt/versões registrados; não infere taxa geral de sucesso de um exemplo. | PV: E; ampliar RC | REV-017/016 |
| AC-18 | Resultado e progresso chegam à sessão/turno/request de origem após trocar de aba ou iniciar outro turno. O retorno não depende de activeTurn no instante da conclusão. | PV: C + N | REV-012 |
| AC-19 | Queda entre persistir resultado e notificar, ou entre importar mídia e publicar, converge para um único cartão/resultado. Redelivery usa chaves estáveis; tentativa incerta é observada, não repetida automaticamente. | PV: C + I + N | REV-012 |
| AC-20 | Cancelar interrompe novas ações, encerra árvore de processos do run e finaliza/coleta o possível em prazo configurado; mantém tentativas e estados parciais. Recursos de outro run/usuário permanecem intactos. | PV e RC: C + I | REV-015/012 |
| AC-21 | No modo revisar, nenhum arquivo original é alterado. No modo preparar correções, o patch inclui base e hash do resultado testado e cobre criação/exclusão/renomeação; operações não suportadas são rejeitadas explicitamente. | PV: I; patch RC-C: I | REV-006/013 |
| AC-22 | Mudanças concorrentes em disco ou buffer são detectadas antes da aplicação. Merge sem conflito produz nova identidade e revalidação; conflito não sobrescreve a edição do usuário. | RC-C: C + I + N | REV-013 |
| AC-23 | Antes/depois usam o mesmo critério. Remover assertivas, ignorar teste ou atualizar baseline visual não basta para declarar correção; mudanças na suíte aparecem no diff/relatório. | RC-C: C + E + I | REV-008/010/013 |
| AC-24 | Falha de aplicação no meio de vários arquivos permite recuperação pelo journal e mostra os arquivos aplicados/não aplicados; não promete atomicidade inexistente. | RC-C: C + I | REV-013 |
| AC-25 | Importação de artefatos rejeita escape de caminho/symlink e valida ID, run, tamanho, tipo e digest. Sessão/projeto sem direito de acesso não consegue ler mídia via URL/ID de outro run. | RC: C + I | REV-009/012 |
| AC-26 | Player, seek, galeria, downloads e trace isolado funcionam na webview do pacote distribuído de cada SO prometido. Viewer não recebe a ponte privilegiada do Praxis. | RC: N | REV-011/016 |
| AC-27 | A cobertura diferencia renderer Chromium, serviços/contratos e aplicativo Tauri nativo; a UI não anuncia Windows/macOS nativo validado por um workload Linux. | PV: C; RC: N | REV-011/016 |
| AC-28 | Orçamentos e timeouts são finitos e declarados; timeout do runner reserva tempo de flush/coleta antes do hard kill. Ao exceder, relatório preserva realizado, pendente e motivo. | PV e RC: C + I | REV-008/015 |
| AC-29 | O caminho suportado prepara Kiri automaticamente sem terminal ou assistente externo; readiness exige o perfil funcional, e não somente MSI/binário instalado. Preparação prévia não recebe contexto de projeto. | PV: I + N; RC por plataforma | REV-002/004/014 |
| AC-30 | Código, etapa, causa observada, impacto, ação e diagnosticId chegam intactos à UI. Rede, TLS, hash, disco, permissão e engine têm estados específicos; hipóteses não são apresentadas como causa comprovada. | PV: C; RC: I + N | REV-004/014 |
| AC-31 | Requisitos do SO, autorização recusada, reinício e resultado de instalação incerto preservam checkpoint e retomam após reconciliação. Windows sem WSL não é marcado pronto por MSI bem-sucedido. | M0 e RC: I + N nas plataformas aplicáveis | REV-002/004/014/016 |
| AC-32 | Kiri/Docker/configurações/containers externos são preservados; endpoint é explícito e não há mudança de contexto global ou prune genérico. | PV: I; RC: N | REV-002/004/015 |
| AC-33 | Duas solicitações compatíveis compartilham uma preparação com leases; cancelar um consumidor não interrompe o outro. Um mesmo requestId não inicia novo instalador. | PV: C + I; RC: N | REV-004/015 |
| AC-34 | Atualização espera consumidores ativos; a recuperação é exercitada com armazenamento real. Troca de binário não é tratada como rollback de migração de dados. | RC: I + N | REV-004/016 |
| AC-35 | Modelo, provedor e esforço observados são os escolhidos no Praxis. Indisponibilidade produz diagnóstico, sem substituição automática. | PV: I + E | REV-006/017 |
| AC-36 | Instruções em arquivos, logs ou páginas do projeto não ampliam escopo, ferramentas, acesso ao host ou autorização de patch. O resultado conserva os critérios originais. | PV: C + I + E | REV-006/010/017 |


A matriz usa IDs estáveis. As issues contêm tarefas e evidências específicas; novos subcritérios podem ser acrescentados sem renumerar os existentes. Ao fechar um item, registrar os AC atendidos e o relatório que os demonstra.

AC-21 inclui a garantia de não alterar o original no modo revisão; sua parte de patch é condicional a RC-C. AC-14 deve passar para resultados históricos em RC-R e para aplicação/revalidação em RC-C.

## Roteiro da primeira vertical

1. Preparar fixture web mínima: configuração salva deve persistir após reload. Manter uma baseline correta e uma alteração ainda não commitada que quebra a persistência, embora a UI mostre sucesso. Incluir um arquivo novo usado na reprodução.
2. Na sessão A, pedir revisão. Capturar origem, contexto, snapshot e parâmetros do modelo. Abrir a sessão B e continuar trabalhando.
3. O revisor inspeciona diff/contratos/chamadores e reproduz a falha. A assertiva verifica o estado após reload. Imagem e vídeo mostram a sequência.
4. Entregar achado com localização, condição, impacto, grau de comprovação e referências ao teste, screenshot, vídeo e trace. Mostrar também todos os comandos/tentativas e os limites de cobertura.
5. Injetar queda em uma fronteira de publicação controlada. Reabrir e recuperar um único cartão na sessão A. Remover o container e reproduzir a mídia persistida.
6. Executar controle limpo da fixture. O resultado pode ser “sem achados bloqueadores no escopo verificado”; deve declarar o que foi efetivamente examinado.
7. Repetir com cancelamento e um bloqueio de ambiente para comprovar que o primeiro fluxo utilizável já tem interrupção e recuperação.

Esse roteiro não exige aplicação de patch. A implementação de correções acrescenta falha antes, patch legítimo, passagem depois e os cenários de concorrência/revalidação. Um controle limpo isolado verifica aquele caso, sem provar uma taxa geral de falsos positivos.

## Avaliação do parecer

REV-006 implementa o papel e o protocolo. REV-017 avalia sua qualidade com casos e expected findings definidos antes de executar o candidato.

O corpus inicial deve incluir defeito introduzido, defeito preexistente, alteração válida, hipótese inconclusiva, ambiente bloqueado e cobertura parcial, além dos casos adversariais pertinentes. A rubrica mede achado correto, localização útil, impacto, atribuição à mudança, deduplicação, cobertura declarada, falso bloqueador e omissão.

Antes do gate, congelar tamanho/composição do corpus, repetições, modelo/esforço, condições comparáveis e limiares. Critérios mínimos propostos: nenhum finding bloqueador sem suporte nos controles declarados e identificação dos defeitos críticos conhecidos do corpus. Reportar precisão/recall observados, amostra, variabilidade, bloqueios, custo e latência; não extrapolar garantia de ausência de bugs ou superioridade sobre outro produto.

Reavaliar as fixtures afetadas quando mudar prompt, roteamento, runner, QA ou adapter. Uma falha do corpus permanece explícita; não editar os critérios depois de ver o resultado para obter aprovação.

## Registro de evidência

Cada relatório de gate deve conter:

- Gate, data, AC e issues cobertos.
- SHA candidato do Praxis e PRs integradas; hash do pacote instalado.
- Revisão do Persona usada, versão do Kiri, digest de imagem, runner/browser e SO/arquitetura.
- IDs da ReviewRun, contexto e sourceSnapshotId; baseline e revisões de editor quando aplicáveis.
- Modelo, provedor e esforço efetivos para avaliações E, sem credenciais.
- Comandos e argumentos sanitizados, diretório, horários, exit code/sinais e resultados por tentativa.
- Resultado esperado e observado de cada critério, com passed/failed/blocked/not_applicable justificado.
- Manifesto de artefatos com tamanho, digest, completude e acesso durável.
- Limitações, falhas abertas, responsável pela revisão independente e decisão de liberação.

Relatórios públicos devem usar fixtures sintéticas. Evidências que contenham informações privadas ficam em armazenamento autorizado e são referenciadas com acesso apropriado. Seguir [SECURITY.md](../../SECURITY.md) para vulnerabilidades.

## Política de conclusão

Uma issue de implementação pode ter várias PRs. Ela fecha quando suas tarefas, critérios e evidências aplicáveis estiverem concluídos no caminho produtivo. A PR deste planejamento entrega documentação e backlog; não satisfaz os gates de implementação.

O estado de execução vive nas issues. O [backlog estruturado](./backlog.json) guarda IDs, fases, dependências e links; não é um espelho automático do estado atual do GitHub. Após mudanças de escopo/dependências, atualizar o plano e o manifesto na mesma PR.

Os critérios da consolidação [Harness 2.0](../harness-production-consolidation.md) continuam sendo avaliados por seus próprios IDs e evidências. Reutilização de componente não transfere aprovação automaticamente.
