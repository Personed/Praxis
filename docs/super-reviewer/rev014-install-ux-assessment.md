# Avaliação REV-014 — instalação discreta, diagnóstico específico e recuperação na interface

Data: 2026-12-05. Fonte normativa: issue [#934](https://github.com/Personed/Praxis/issues/934), épico [#921](https://github.com/Personed/Praxis/issues/921), contrato de produto `installation.md` e contrato estrutural REV-004.

## Escopo desta fatia

Esta fatia entrega somente inventário, reconciliação contratual e validador estrutural executável para a experiência de preparação/instalação na interface Praxis. Ela **não** implementa renderer, IPC, componentes, localização real, exportação de diagnóstico, integração RuntimeManager, fluxo nativo de autorização/reinício nem testes de UI. O status permanece `contract_only_not_implemented`; zero itens são `verified` ou `homologated`.

Contrato ≠ prova. O validador rejeita violações estruturais, mas não renderiza UI, navega por teclado/leitor de tela, executa Kiri real nem valida pacote distribuído. Homologação futura exige fixtures versionadas, verificação de acessibilidade, happy-path/erro/autorização/reinício reais e evidência de conteúdo exportado sem transmissão automática.

## Reconciliação

| Fonte | O que já cobre | Composição em REV-014 |
| --- | --- | --- |
| REV-002 | Comprova mecanismos/plataformas de bootstrap e smoke. | REV-014 não amplia suporte nem transforma runtime-pass em homologação de UX/produto. |
| REV-004 | Contrata protocolo, estados, erros sanitizados, `diagnosticId`, leases e recuperação do RuntimeManager. | REV-014 projeta esses fatos na UI sem perder código/causa/ID e sem inventar ação ou progresso. |
| `installation.md` | Define experiência discreta, pipeline, catálogo de falhas, exportação local e regras por plataforma. | REV-014 torna essas invariantes executáveis em contrato estrutural, sem implementar a interface. |
| Persona `preparation.js` | Perde `message/progress.message` e reduz erros a estado genérico. | REV-014 exige preservação de mensagem, causa observada, ação e detalhes técnicos desde o contrato até a projeção de UI. |

## Inventário funcional exigido

A issue pede experiência integrada e acessível de preparação automática. O contrato estrutural cobre:

1. progresso discreto sem bloquear o restante do aplicativo e sem abrir terminal/janela Kiri no caminho com requisitos presentes;
2. projeção de autorização nativa pendente, reinício necessário, retomada, cancelamento solicitado/confirmado e resultado incerto;
3. cartão principal com título, impacto e ação; detalhes expansíveis com etapa, causa observada, exit code/stderr sanitizado e `diagnosticId`;
4. mapeamento específico de HTTP 403/407/429, TLS, disco, permissão, WSL/virtualização, incompatibilidade, engine e browser;
5. separação entre fato observado e hipótese; nunca recomendar desativar TLS, ampliar privilégios ou executar limpeza global;
6. retries somente quando permitidos, fluxo nativo quando necessário e limpeza somente de caches elegíveis do Praxis;
7. exportação local sanitizada, sem segredos e sem envio automático a terceiros;
8. localização, foco/teclado/leitor de tela/anúncio de progresso e ausência de porcentagem inventada quando progresso não é mensurável.

## Invariantes estruturais

O contrato executável está em [`rev014-install-ux-contract.json`](rev014-install-ux-contract.json) e o validador em `apps/desktop/scripts/validate-rev014-install-ux-contract.mjs`. Invariantes principais:

- código, etapa, causa observada e `diagnosticId` permanecem idênticos entre operação, projeção de UI e exportação;
- UI nunca reduz erro específico a “instale o Kiri” nem apresenta hipótese como causa comprovada;
- caminho automatizado com requisitos presentes não usa terminal técnico nem janela/assistente Kiri;
- autorização/reinício pertence ao usuário/SO, é explicado, retomável e revalida estado antes de repetir mutação;
- cancelamento distingue solicitação, confirmação observada e resultado incerto;
- bloqueio de ambiente não vira falha de teste/assertion do projeto;
- progresso indeterminado não tem porcentagem; detalhes desconhecidos caem em fallback sem inventar causa;
- diagnóstico exportado é local, sanitizado, sem segredos e sem transmissão automática.

## Verificação futura necessária

A implementação real precisa testar todos os estados com fixtures versionadas e mensagens desconhecidas; foco, teclado, leitores de tela e anúncio de progresso/erro; happy-path, erro recuperável, autorização e reinício reais na matriz escolhida; exportação local e ausência de transmissão automática. Mocks validam apenas contrato/renderização e não contam como homologação do aplicativo distribuído.
