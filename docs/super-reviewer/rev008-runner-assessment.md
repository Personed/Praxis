# Avaliação REV-008 — runner de investigação web/CLI com resultados completos

Data: 2026-12-05. Fonte normativa: issue [#932](https://github.com/Personed/Praxis/issues/932), épico [#921](https://github.com/Personed/Praxis/issues/921) e contratos/perfis REV-003/006/007/009.

## Escopo desta fatia

Esta fatia entrega somente inventário, reconciliação contratual e validador estrutural executável para um runner web/CLI confinado ao `ReviewRun`. Ela **não** implementa runner, adapters CLI/Playwright, bridge Pi, ledger de produção, readiness, descoberta de testes, dados, screenshots/vídeo/trace, budget enforcement nem execução em Kiri. O status permanece `contract_only_not_implemented`; zero itens são `verified` ou `homologated`.

Contrato ≠ prova. O validador rejeita violações estruturais, mas não executa CLI/browser, não observa readiness, não descobre testes, não mede timeout/flush, não roda fixture defeituosa e não comprova isolamento real entre execuções. Homologação futura exige integração real em Kiri, falhas controladas e evidências exportadas.

## Reconciliação de dependências

| Dependência | Composição em REV-008 |
| --- | --- |
| REV-003 | Define fixture vertical, baseline + variante defeituosa em toda prova e pacote de evidências com hash/exportação antes da remoção. REV-008 referencia esse perfil sem reabrir homologação. |
| REV-006 | Define ambiente Kiri designado, ferramentas confinadas, ledger/contexto e protocolo do papel. REV-008 consome a identidade e não executa no host. |
| REV-007 | Ledger registra tentativas, estados, evidências, resultado incerto e proveniência run/attempt. REV-008 produz fatos estruturados para esse ledger. |
| REV-009 | Artefatos duráveis/mídia longa são importados por referência; REV-008 não redefine persistência nem digest. |

## Inventário funcional exigido

A issue pede runner web/CLI confinado, integrado à ponte Pi e ao ledger. O contrato estrutural cobre:

1. plano versionado com critérios, comandos, cenários, perfil, snapshot e orçamento, preservando comandos do projeto/lockfiles;
2. preparação/aplicação/serviços somente no ambiente designado, readiness observado, dados próprios e identidade por run;
3. adapters CLI e Playwright com início/fim, argumentos, cwd, exit/sinal, descobertos, ignorados, interrompidos e todas as tentativas;
4. separação explícita entre falha de asserção, falha de infraestrutura, ausência de execução, skipped-only, timeout e flaky;
5. retry aprovado classificado como flaky sem apagar a tentativa original;
6. referências de screenshot/vídeo/trace pelo contrato REV-003 e importação REV-009, com flush reservado antes do hard timeout;
7. fixture defeituosa e controle limpo da primeira vertical, incluindo investigações que não confirmaram hipótese.

## Invariantes estruturais

O contrato está em [`rev008-runner-contract.json`](rev008-runner-contract.json) e o validador em `apps/desktop/scripts/validate-rev008-runner-contract.mjs`. Invariantes principais:

- plano e ambiente carregam `runId/attemptId/snapshotId/profileVersion`; comandos do projeto e lockfiles não são reescritos;
- nenhuma etapa cai no host; ação fora do ambiente é negada sem execução alternativa;
- readiness observado é obrigatório antes de testes dependentes; app não iniciado deixa testes dependentes bloqueados/não executados, nunca falha de asserção inventada;
- cada tentativa preservada inclui início/fim, argv/cwd, exit/sinal e contadores de descobertos/ignorados/interrompidos;
- zero testes e skipped-only não são aprovação; falta de execução não vira validação;
- retry só existe com aprovação explícita, conserva tentativa original e classifica resultado agregado como flaky;
- artefatos têm `artifactRef` durável, hash medido após finalização, exportação antes da remoção e flush reservado;
- baseline e variante defeituosa executam em toda prova; controle passa e defeito falha, sem confundir infraestrutura com asserção.

## Verificação futura necessária

A implementação real precisa contratos determinísticos de parsing/projeção/deadline/descoberta/retry, integração real em Kiri com CLI/browser/banco quando necessário, falhas controladas de readiness/timeout e teste adversarial de roteamento que confirma negação sem host fallback. Mocks ou este contrato não contam como homologação.
