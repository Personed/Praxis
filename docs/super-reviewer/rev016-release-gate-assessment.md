# Avaliação REV-016 — homologação do pacote Tauri e liberação por plataforma

Data: 2026-12-05. Fonte normativa: issue [#938](https://github.com/Personed/Praxis/issues/938), épico [#921](https://github.com/Personed/Praxis/issues/921) e contratos REV-011/012/013/014/015/017, além dos relatórios REV-002/003.

## Escopo desta fatia

Esta fatia entrega somente inventário, reconciliação contratual e validador estrutural executável para o gate de release por plataforma. Ela **não** executa pacote Tauri, instalador, máquina limpa, webview nativa, WSL, proxy/TLS, download, revisão real, mídia, recuperação, limpeza nem qualificação de correções. O status permanece `contract_only_not_implemented`; zero itens são `verified` ou `homologated`.

Contrato ≠ prova. O validador rejeita violações estruturais, mas não instala o aplicativo, não abre webview nativa, não mede pacote/hash, não testa permissões, não executa revisão e não verifica engines/containers reais. Homologação futura exige matriz real por combinação anunciada e relatório de gaps.

## Reconciliação de dependências

| Dependência | Composição em REV-016 |
| --- | --- |
| REV-002/003 | Bootstrap e evidências de mídia precisam ser revalidados no pacote candidato; este gate não pode ser a primeira prova do bootstrap Windows. |
| REV-011/012 | Cartão/sessão original, mídia, reabertura e publicação sem duplicação/retarget. |
| REV-014/015 | Preparação/erros/recuperação e preservação de engines, containers e recursos externos do usuário. |
| REV-017 | Classificação de achados, suspeitas, limitações, infraestrutura e não executado no pacote real. |
| REV-013 | Gate adicional somente quando o modo correções for anunciado; ausência não bloqueia revisão v1 declarada. |

## Inventário funcional exigido

A issue pede relatório de qualificação do pacote candidato por SO/versão/arquitetura, com evidências de bootstrap, revisão real, mídia, publicação, recuperação e limpeza. O contrato cobre:

1. identidade exata do candidato: commit/hash do pacote, manifest Kiri, instalador/assinatura, imagem/digest e configuração WSL quando pertinente;
2. matriz candidata Windows/Linux/macOS com estados explícitos e sem presumir decisão do usuário;
3. máquina limpa, instalação compatível/incompatível e coexistência com engines/containers do usuário;
4. download interrompido, cache offline íntegro, proxy/TLS, pouco disco, cancelamento, crash, retomada e update coordenado;
5. revisão com snapshot dirty/untracked, defeito e controle, captura/exportação, player nativo, sessão original, reabertura e limpeza;
6. cenários Windows de WSL pronto/ausente/consentimento/reboot/virtualização indisponível/aprovação recusada quando Windows for anunciado;
7. distinção entre mocks, integração runtime e aceite do pacote instalado;
8. revisão v1 independente do modo correções, que exige REV-013 somente quando incluído no lançamento.

## Invariantes estruturais

O contrato está em [`rev016-release-gate-contract.json`](rev016-release-gate-contract.json) e o validador em `apps/desktop/scripts/validate-rev016-release-gate-contract.mjs`. Invariantes principais:

- somente combinações selecionadas e verificadas podem ser marcadas suportadas; capacidade não testada permanece explícita;
- pacote/SO/webview nativos são obrigatórios para aceite; renderer Chromium, bridge mockada ou workflow existente não substituem prova;
- sucesso de outro commit ou presença de workflow nunca aprova o candidato;
- com requisitos presentes não há terminal, janela Kiri ou configuração manual; autorização/reinício são claros e retomáveis;
- sessão original recebe achados/evidências sem duplicação após troca de aba/reabertura;
- recursos externos do usuário sobrevivem preparação, revisão, cancelamento, update permitido e limpeza;
- revisão v1 e correções opcionais têm gates separados; correção anunciada exige cenários REV-013;
- relatório registra comandos, códigos/tempos, logs sanitizados, evidências visuais e limitações.

## Verificação futura necessária

A implementação real precisa matriz de aceitação por combinação anunciada, evidências visuais e mídia reproduzida na webview do pacote, falhas específicas/backend→UI, recursos externos antes/depois e ausência de órfãos, ressalvando incerteza registrada. Mocks ou este contrato não contam como homologação.
