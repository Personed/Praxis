# Avaliação REV-011 — cartão de revisão com achados, cobertura e evidências reproduzíveis

Data: 2026-12-05. Fonte normativa: issue [#935](https://github.com/Personed/Praxis/issues/935), épico [#921](https://github.com/Personed/Praxis/issues/921) e contratos REV-007/009/010/012/014.

## Escopo desta fatia

Esta fatia entrega somente inventário, reconciliação contratual e validador estrutural executável para o cartão React de revisão. Ela **não** implementa renderer, componentes, tokens, player, galeria, CSP, paginação, integração de eventos/artefatos nem testes visuais. O status permanece `contract_only_not_implemented`; zero itens são `verified` ou `homologated`.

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
