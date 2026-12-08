# REV-005 — avaliação e contrato estrutural de contexto/snapshot

Data: 2026-12-05. Fonte normativa: issue [#926](https://github.com/Personed/Praxis/issues/926), contratos REV-001 e contrato estrutural REV-007 já integrado em main.

## Limite anti-fabricação

Esta fatia entrega somente inventário, reconciliação contratual e validador estrutural executável. Ela **não** implementa exportador de snapshot, congelamento de contexto, overlay de editor, materialização isolada, paginação real de histórico nem prova com Git/não Git. O status permanece `contract_only_not_implemented`; zero itens são `verified` ou `homologated`.

Contrato ≠ prova. Um documento aceito pelo validador é apenas uma estrutura compatível com as invariantes; não evidencia captura real, conteúdo materializado ou isolamento de execução.

## Inventário e reconciliação

| Área existente | Observação em main | Consequência para REV-005 |
| --- | --- | --- |
| `captureCheckoutTree` | Usa índice temporário e `git add -A`/`write-tree`; não altera HEAD nem índice real, mas escreve objetos dangling no object storage. | É base reutilizável para fingerprint Git, não snapshot completo/exportador nem manifesto de exclusões. |
| `captureCheckoutSnapshot` | Cria commit/ref de checkpoint a partir da árvore capturada. | Serve como referência de mecanismo existente; REV-005 exige snapshot imutável de revisão sem confundir `sourceSnapshotId` com HEAD. |
| `agent-event-store.ts` | Já possui cursor keyset por `rowid` e páginas limitadas. | É referência para cursor fixo/paginação; ainda não é pacote imutável de contexto de revisão. |
| Contrato REV-001 `ReviewContextBundle` | Já exige objetivo, critérios, referências autorizadas, cursor fixo, manifesto e omissões explícitas. | REV-005 detalha durabilidade/materialização e integra essas referências sem redefini-las. |
| Contrato REV-007 | Exige `contextSnapshotId`, `sourceSnapshotId` e proveniência imutável em runs/comandos/testes/artefatos. | REV-005 define como esses IDs são produzidos estruturalmente; o ledger consome, não reinventa, essa proveniência. |
| Runtime de produção | Não há exportador REV-005, overlay confiável de buffers nem materializador isolado de revisão. | Implementação e migrações ficam fora desta fatia. |

## Invariantes contratuais principais

1. `originSessionId`, `originAgentRunId`, `originMessageId` e cursor fixo são imutáveis após a admissão.
2. Resumo/índice para o modelo nunca substitui silenciosamente o registro integral paginado.
3. `sourceSnapshotId` identifica o conteúdo efetivamente materializado; SHA de HEAD é metadado complementar e nunca a identidade do conteúdo sujo/não commitado.
4. Dirty/staged/unstaged/untracked/remoções/renomeações/binários/modos e exclusões relevantes têm entrada ou indisponibilidade explícita.
5. Buffer não salvo só é sobreposto com conteúdo+revisão confiáveis; sem essa capacidade, a cópia declara versão em disco e não afirma captura do buffer.
6. A captura não altera HEAD, índice real, worktree original ou buffers do usuário; mutação durante captura exige nova validação.
7. Paths permanecem relativos e contidos; links/mounts/credenciais/contexto de outra sessão são negados fail-closed.
8. Segredos temporários de teste ficam fora do contexto do modelo e são referenciados apenas por identidade de mecanismo restrito.
9. Baseline, submódulos/LFS e arquivos ignorados necessários são registrados; ausência/indisponibilidade não vira silêncio.

## Cobertura estrutural nesta fatia

| Pedido da #926 | Estado nesta fatia |
| --- | --- |
| Capturar origem, cursor fixo, objetivo/critérios/referências autorizadas | Contrato e validador estrutural. |
| Histórico integral paginado até cursor, sem substituição por resumo | Contrato e invariantes executáveis; sem store real. |
| Reusar snapshot Git e representar dirty/untracked/remoções/binários/modos | Contrato de manifesto e fixture Git; sem exportador real. |
| Snapshot não Git por manifesto/hash e baseline explícita | Contrato e fixture não Git; sem hash real de conteúdo. |
| Overlay confiável de buffers ou declaração de indisponibilidade | Contrato e fixtures de buffer confiável/indisponível. |
| Consistência antes/depois, paths/links e materialização isolada | Invariantes estruturais; sem materializador real. |
| Segredos temporários fora do contexto do modelo e isolamento entre sessões | Invariantes estruturais; sem enforcement de runtime. |
| Fixtures reais Git/não Git, mutações durante captura, paginação longa e isolamento | Não executados; exigem implementação e prova posterior. |

## Artefatos desta fatia

- `rev005-context-snapshot-contract.json`: contrato canônico estrutural e fixtures válidos estruturalmente.
- `apps/desktop/scripts/validate-rev005-context-contract.mjs`: validador estrutural executável.
- `apps/desktop/scripts/validate-rev005-context-contract.test.mjs`: testes de aceitação estrutural e falhas obrigatórias.


## F1 — artefato `ReviewContextBundle` implementado, não integrado

`apps/desktop/src/main/agent/review-context-bundle.ts` monta e persiste um artefato imutável content-addressed de contexto em escopo explícito `saved_files_on_disk`, reutilizando o histórico congelado, a materialização de arquivos salvos e os snapshots canônicos já existentes. O artefato é exercitado contra o contrato estrutural desta issue em fixtures reais temporárias Git e não Git. Como segredos/isolamento ainda não são enforced em runtime, o artefato honestamente usa `not_enforced_in_this_slice`; portanto o validador estrutural reporta exatamente as não conformidades conhecidas de `secretBoundary` e `materialization.crossSessionAccess`. Esses campos não foram preenchidos como `denied` apenas para passar no contrato. `captureConsistent`/`mutationDuringCapture` são emitidos a partir do veredito retornado por `materializeReviewSource`; a materialização falha fechado quando inventário ou stat mudam durante a cópia. `copyValidatedAfterCapture` só se torna verdadeiro no objeto retornado por `canonicalizeReviewSourceSnapshot` depois de `validateCanonicalSourceSnapshot` revalidar bytes/manifesto persistidos. `historyCursor` é explicitamente o `origin_event_rowid` congelado na captura, não `entries.length`; páginas preservam os cursores reais paginados.

F2a implementada: `materializeReviewSource` retorna `materialization` com contagens e proveniência das checagens (`inventoryCompared`, `filesStatCompared`, `filesCopiedNofollow`); `canonicalizeReviewSourceSnapshot` preserva esse veredito apenas em memória e marca `copyValidatedAfterCapture` somente após validação canônica real. `materialization` é deliberadamente excluído do artefato canônico persistido e do digest/identidade do source snapshot, preservando compatibilidade com artefatos/consumidores existentes. O bundle copia os valores do veredito sem substituí-los por literais. Por compatibilidade com hidden-view, o materializador conta symlinks externos/dangling sem rejeitá-los por padrão; somente o bundle opta por `rejectEscapingSymlinks` e falha fechado antes da publicação. `pathEscapeCount` registra violações de path detectadas antes do fail-closed durante inventário/validação/cópia, mas não é uma contagem independente quando a falha interrompe a captura; no caminho Git o inventário vem da árvore e os arquivos são verificados ao serem abertos/copiados. Bundles persistidos no shape pré-F2a, sem `materialization.checks`, são explicitamente rejeitados pelo validador do bundle por inconsistência estrutural. F2b dispatch integration foi implementada nas fatias posteriores descritas abaixo; permanecem abertas F2c secret isolation e F2d editor overlay.

F2b implementada como **transporte explícito/opt-in, não homologado**: `runSubagent` pode receber uma referência `reviewContextBundle` já construída, valida o artefato antes de criar o filho, usa o diretório canônico `content` como cwd somente nesse modo e embute o bundle validado completo uma única vez no prompt inicial. Repositórios grandes podem exceder a janela de contexto do modelo; essa limitação de escala é explícita e nunca deve ser contornada por truncamento silencioso. Na integração REV-006, `read`/`grep`/`find`/`ls` são substituídos por implementações confinadas ao snapshot canônico e nenhuma ferramenta de escrita/execução é registrada; por isso o confinamento de leitura não depende apenas de cwd. O bundle e o source snapshot continuam revalidados ao término do filho e mutação do conteúdo canônico marca o resultado como adulterado/falho. F2c secret isolation e F2d editor overlay permanecem abertos. O artefato declara omissões explícitas e não deve ser apresentado como contexto completo nem como prova Kiri/pacote real.

REV-006 fatia 1 implementada como **callsite experimental, default-off e não homologado**: quando `MODUS_REVIEW_CONTEXT_BUNDLE` está ligada, o dispatch do perfil `reviewer` pela ferramenta `task` admite um review run real no ledger, congela o histórico factual da sessão de origem, constrói o bundle sob `userData/review-context-artifacts` e cria uma sessão filha Pi real com `parentSessionId` no diretório canônico do snapshot. A filha usa recursos descartáveis em memória, não aceita continuação nem resume depois do prompt inicial, usa o modelo/effort derivados sem fallback, somente ferramentas read-only confinadas e um contrato JSON estrito hypothesis-only. Achados suportados entram no ledger como hipóteses; saída malformada, fora de escopo, com localização inexistente no snapshot ou `confirmed` sem reprodução falha fechado sem heurística legada. O settle/publicação usa o pipeline review-context existente e cancelamento do pai confirma revogação com publicação única. Com a flag desligada, o caminho permanece sem o campo `reviewContextBundle` e sem o I/O novo. Não há fallback silencioso: ausência de mensagem/run de origem, modelo/effort não derivável, artifactRoot dentro do workspace ou política incompatível falham antes do dispatch. `effortId` é derivado pela mesma resolução default do modelo usada na criação do child porque esta fatia não transporta override de thinking; se essa derivação não existir, a admissão falha. `environmentProfileId = host-pi-canonical-copy-readonly:v1` descreve apenas a cópia canônica host/Pi com ferramentas read-only confinadas desta fatia; ele **não** é um profile de sandbox, não é Kiri e não satisfaz REV-012. A retenção desses artefatos permanece para REV-009.

O Pi vincula o bundle à sessão, ao run ativo e à mensagem de origem. O host rejeita uma referência de outro turno antes de abrir o histórico e a cópia de código. Após validar o bundle, o Pi confere de novo se o turno ainda está ativo antes de criar o filho. Os testes exercitam as três incompatibilidades de origem, a rejeição de um bundle válido após troca de turno e o dispatch com resultado disponível por `wait`. O isolamento de filesystem e credenciais segue na [REV-005](https://github.com/Personed/Praxis/issues/926).

## Fidelidade de arquivos rastreados na árvore Git

`captureCheckoutTree` incorpora os arquivos que continuam no índice real e passaram a corresponder às regras de ignore. O índice temporário recebe essas entradas filtradas pela chamada. Em seguida, o Git registra o estado atual do checkout, incluindo as remoções e a normalização configurada no repositório. Os testes cobrem exclusão por glob, arquivo ignorado sem rastreamento, subdiretório, nomes citados pelo Git e preservação do HEAD e do índice real. A materialização isolada e o manifesto de conteúdo seguem na [REV-005](https://github.com/Personed/Praxis/issues/926).

## Histórico congelado na admissão

A invocação recupera referências de anexos da mensagem de usuário que originou a revisão. A referência identifica a entrada congelada e a posição do anexo. O host resolve os bytes pelo ledger com o mesmo escopo de sessão, run e mensagem. O bundle leva as referências e o histórico integral continua arquivado sob o cursor fixo. O teste altera o evento ao vivo depois da admissão e verifica que os bytes congelados seguem recuperáveis e que um anexo de outra mensagem fica fora da seleção.

Históricos de versões anteriores podem conter prompts sem cursor de evento. O bundle conserva o prompt e seu ID, marca a ausência de cursor e mantém o cursor real da sessão para as páginas que contêm eventos. A validação do bundle confere o índice com as entradas do histórico canônico. Um teste de invocação grava no SQLite uma página inteira de prompts legados seguida dos eventos do turno atual e verifica as duas páginas.

O ledger fixa o cursor da sessão de origem e copia os eventos para o arquivo local da revisão na mesma transação da admissão. A cópia preserva os payloads, incluindo imagens anexadas a mensagens. Prompts legados sem delta de usuário ficam disponíveis como entradas próprias. Uma repetição da admissão reutiliza o mesmo histórico.

O `ReviewHistoryStore` lê o histórico por páginas ou pela identidade da entrada. O cursor e as consultas são vinculados à revisão e à sessão e execução de origem. A paginação conserva uma entrada que excede o orçamento de bytes e permite lê-la sozinha. Os testes cobrem mais de 500 eventos, duas sessões, um anexo recuperado pela identidade da mensagem e a reabertura do SQLite depois de apagar as linhas originais da fixture.

## Materialização dos arquivos salvos

O materializador cria um diretório privado fora do projeto. Para Git, usa a árvore temporária para identificar os arquivos do checkout e lê seus bytes da versão salva em disco. Para diretórios sem Git, inventaria os arquivos e preserva diretórios vazios. O identificador `sourceSnapshotId` combina caminhos, modos e hashes dos arquivos copiados e diretórios materializados. O SHA de HEAD identifica o baseline quando existe.

O relatório registra exclusões solicitadas, arquivos ignorados, submódulos e links. Um arquivo ignorado necessário pode ser incluído por caminho explícito. A presença de um ponteiro LFS é registrada no manifesto. Alterações de inventário ou do arquivo de origem durante a cópia invalidam a captura e descartam o diretório temporário.

Os testes cobrem Git e diretórios sem Git, conteúdo staged e unstaged, renomeação, remoção, arquivos binários e executáveis, nomes Unicode e mudanças concorrentes durante a cópia. A montagem do contexto entregue ao modelo, a seleção de referências autorizadas e o overlay dos buffers do editor seguem na [REV-005](https://github.com/Personed/Praxis/issues/926).
