# Avaliação REV-013 — patches por achado preservando edições concorrentes

Data: 2026-12-05. Fonte normativa: issue [#936](https://github.com/Personed/Praxis/issues/936), épico [#921](https://github.com/Personed/Praxis/issues/921) e contratos REV-005/008/009/010/011/012.

## Escopo desta fatia

Esta fatia entrega somente inventário, reconciliação contratual e validador estrutural executável para preparar/aplicar patches ligados a achados. Ela **não** implementa patch generation, edição isolada, comparação de buffers, merge três-vias, journal/backup, integração editor/Git, crash recovery nem revalidação pelo runner. O status permanece `contract_only_not_implemented`; zero itens são `verified` ou `homologated`.

Contrato ≠ prova. O validador rejeita violações estruturais, mas não aplica patch, não compara bytes reais, não resolve conflitos, não executa crash injection e não revalida workspace. Homologação futura exige integração real com dirty/untracked, buffers não salvos, concorrência, crash no meio de múltiplos arquivos e replay antes/depois.

## Reconciliação de dependências

| Dependência | Composição em REV-013 |
| --- | --- |
| REV-005 | Base/snapshot congelado identifica conteúdo testado; REV-013 nunca restaura snapshot integral sobre o workspace. |
| REV-008/010 | Execuções antes/depois e QA definem evidência de validação/revalidação sem remover critérios. |
| REV-009 | Evidências antes/depois permanecem duráveis e acessíveis após aplicação. |
| REV-011 | UI distingue available/applied/conflict/needs_revalidation com evidências. |
| REV-012 | Entrega/journal mantém sessão e proveniência; falhas incertas não são replay cegamente. |

## Inventário funcional exigido

A issue pede patch ligado a achado, snapshot e evidências antes/depois, com aplicação por precondições, integração ao editor, conflitos, journal e revalidação. O contrato cobre:

1. escrita somente em cópia isolada no modo preparar correções; revisão nunca escreve no projeto original;
2. patch com base, operações, hash do resultado validado, achados, testes antes/depois e diff dos próprios testes;
3. comparação de disco e buffers imediatamente antes da aplicação, respeitando autorização vigente;
4. merge três-vias ou conflito explícito, sem restauração integral do snapshot;
5. journal/backup recuperável por arquivo com operações concluídas/pendentes e suporte declarado para criação, exclusão, renomeação, modo e binário;
6. `needs_revalidation` quando bytes integrados diferirem do resultado testado; remoção de assertiva/baseline não prova correção.

## Invariantes estruturais

O contrato está em [`rev013-patch-contract.json`](rev013-patch-contract.json) e o validador em `apps/desktop/scripts/validate-rev013-patch-contract.mjs`. Invariantes principais:

- revisão sem modo patch não altera original; modo patch escreve apenas cópia isolada;
- patch tem base/resultado hasheado, achados e evidências antes/depois identificáveis;
- precondição compara disco+buffer no instante da aplicação; divergência vira conflito e nunca sobrescreve usuário;
- operações não suportadas são recusadas fail-closed, nunca aplicadas parcialmente sem journal;
- crash/erro preserva journal/backup e expõe estado real por arquivo;
- bytes finais diferentes do hash testado exigem revalidação e não herdam passing;
- mudanças em testes/baseline ficam explícitas e o critério original permanece verificado;
- UI/report evidenciam available/applied/conflict/needs_revalidation sem esconder evidências.

## Verificação futura necessária

A implementação real precisa contratos de staleness/três-vias/operações/journal, workspace real com dirty/untracked e mudanças concorrentes, crash injetado no meio da aplicação e fluxo Tauri com buffer não salvo. Mocks ou este contrato não contam como homologação.

## Pré-verificação em disco

O plano associa a base e o resultado canônicos às operações de criar, alterar e excluir arquivos. O hash da precondição vincula as operações aos hashes, tamanhos e modos dos arquivos. A verificação usa o workspace admitido e compara os alvos com o estado salvo em disco. Ela registra conflitos quando o usuário alterou ou removeu um arquivo, ocupou um alvo novo ou quando um caminho atravessa um link. Diretórios vazios e substituições entre arquivo e diretório exigem suporte explícito antes da aplicação.

Os testes usam duas cópias canônicas e um workspace real. Foram exercitados uma edição concorrente de mesmo tamanho, um alvo ocupado, um binário novo, mudança de modo, um link e referência de outra sessão. A pré-verificação preserva o disco. A aplicação com journal, a comparação de buffers e a validação em pacote Tauri continuam na [REV-013](https://github.com/Personed/Praxis/issues/936).
