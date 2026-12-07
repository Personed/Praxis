# Avaliação REV-011 — cartão de revisão com achados, cobertura e evidências reproduzíveis

Data: 2026-12-05. Fonte normativa: issue [#935](https://github.com/Personed/Praxis/issues/935), épico [#921](https://github.com/Personed/Praxis/issues/921) e contratos REV-007/009/010/012/014.

## Cartão na sessão de origem

O timeline apresenta o evento `review.result` em um cartão com execução, parecer, cobertura, testes, estado das evidências e identificação do snapshot. A expansão de cada seção lê uma página de achados, testes ou tentativas do ledger. O host valida a sessão e o turno admitidos, a identidade do resultado e o cursor antes de ler os detalhes. Consultar essas páginas não publica eventos nem abre um turno no modelo.

Os estados de mídia parcial aparecem como metadados de importação. A abertura dos bytes, o player, a galeria, o trace isolado e a comprovação no pacote Tauri seguem na [REV-011](https://github.com/Personed/Praxis/issues/935). Os testes locais exercitam reabertura do SQLite, paginação, recusa de outro escopo e projeção de uma única entrada quando a entrega ao vivo encontra o histórico.

## Escopo do contrato inicial

O contrato inicial documentou o inventário e as invariantes do cartão React e incluiu um validador estrutural executável. O status `contract_only_not_implemented` descreve os exemplos desse contrato.

Contrato ≠ prova. O validador rejeita violações estruturais, mas não renderiza UI, não reproduz vídeo/seek/download, não testa teclado/leitor de tela/movimento reduzido e não confirma persistência real ao trocar de aba. Homologação futura exige componentes/contrato, interação real no Tauri e resultado produzido em Kiri.

## Reconciliação de dependências

| Dependência | Composição em REV-011 |
| --- | --- |
| REV-007 | Ledger fornece achados, cobertura, testes/tentativas, proveniência e paginação integral. |
| REV-009 | Artefatos duráveis/mídia são autenticados e preservam originais; o cartão apenas referencia. |
| REV-010 | QA fornece veredito, tentativas, completude de evidência e validade do workspace sem rótulos falsos. |
| REV-012 | Eventos persistidos mantêm entrega na sessão original sem turno oculto nem retarget por troca de aba. |
| REV-014 | Diagnósticos/preparação/bloqueio/cancelamento aparecem com causa/ação adequada. |

## Inventário funcional exigido

A issue pede cartão integrado à sessão Praxis com progresso discreto, achados, cobertura, testes/tentativas completos, galeria, player, relatório, diagnósticos e patch. O contrato cobre:

1. componentes/tokens Praxis sem segundo dono de chat;
2. escopo, versão testada, grau de comprovação, impacto/localização, resultado e limites de cobertura;
3. distinção explícita entre hipótese, inspeção e reprodução;
4. navegação paginada por testes/tentativas, relatório completo e logs/trace sob demanda isolados;
5. imagens/vídeo autenticados com loading/error, seek e download preservando originais;
6. preparação, bloqueio, ambiente, mídia incompleta, cancelamento e resultado desatualizado com explicação/ação;
7. persistência de origem/estado/arquivos ao trocar aba/reabrir; conclusão não inicia turno oculto;
8. acessibilidade: rótulos, teclado, foco e movimento reduzido.

## Invariantes estruturais

O contrato está em [`rev011-review-card-contract.json`](rev011-review-card-contract.json) e o validador em `apps/desktop/scripts/validate-rev011-review-card-contract.mjs`. Invariantes principais:

- o cartão permanece na sessão original e troca de conversa não move entrega nem interrompe captura;
- dados de exemplo nunca aparecem como evidência real; parecer pode concluir sem achados;
- cobertura distingue renderer/serviços/Tauri nativo e snapshot efetivamente validado;
- todos os testes/tentativas ficam acessíveis por paginação/exportação, sem truncamento invisível;
- mídia autenticada usa original preservado; erro/loading não é escondido; trace/logs abrem isolados;
- estados incompletos/bloqueados não ficam somente em detalhes técnicos e trazem ação adequada;
- conclusão do cartão não injeta turno oculto de modelo;
- controles têm rótulo, foco, teclado e respeito a movimento reduzido.

## Verificação futura necessária

A implementação real precisa testes de componentes/contrato com fixtures do ledger e verificação visual/interativa no Tauri com resultado Kiri: reproduzir vídeo, buscar posição, baixar, abrir galeria/trace, trocar/reabrir sessão e ler estado. Mocks/screenshots isolados não contam como homologação.
