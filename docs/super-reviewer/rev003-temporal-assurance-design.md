# REV-003 temporal assurance — design

Data: 2026-12-06. Estado factual em 2026-12-12: `linux_x64_temporal_stability_homologated_scoped`. Este documento acompanha `rev003-temporal-assurance-contract.json`; o subcritério de estabilidade temporal Linux x64 do perfil produtivo RuntimeManager foi homologado formalmente pelo Backend após auditoria independente. Isso não é homologação REV-003.

## Escopo de plataforma decidido pelo owner

A homologação final REV-003 é **scoped to Linux x64 by owner decision; multiplatform documented out of scope**. Isso não apaga as dívidas multiplataforma: Windows continua dependente de suporte upstream de first-run, macOS hosted permanece documentado como insuficiente e a cláusula anti-inflação continua ativa. Hidden-view proof execution, temporal stability N=5 e convergência consumidor-final continuam exigidos. Qualquer expansão multiplataforma futura exige prova nova em perfil completo.

## Desenho aprovado

1. O workflow agendado executa **uma** observação produtiva Linux x64 por workflow run. Jobs encadeados no mesmo run não contam como estabilidade temporal.
2. Cada run exporta `temporal-observation.json` com run id/attempt, janela UTC, commit SHA, schema da prova, digest da imagem, versão Kiri, classificação, resultado do validador e SHA-256 do manifest de artefatos.
3. A classificação é tripartite e fail-closed: `proof_pass`, `proof_failed` ou `infrastructure_inconclusive`. Infraestrutura inconclusiva nunca conta como passe e quebra consecutividade.
4. O scoreboard consulta workflow runs separados, baixa artefatos e só usa observações com revalidação independente válida. A conclusão do GitHub sozinha não é evidência.
5. O estado inicial proposto para candidatura é 5 passes consecutivos em runs distintos, com mesmo schema/imagem e intervalo real mínimo de pelo menos 20h entre `finishedAtUtc` de passes consecutivos. O threshold é 20h, não 24h estrito, porque o cron diário pode sofrer jitter/atraso de scheduler já observado em outras rotinas; ainda assim 20h bloqueia o exploit de passes separados apenas pela virada da meia-noite UTC. Esse N é proposta inicial sujeita à homologação do revisor.
6. O scoreboard é exportado como artifact e refletido no repositório somente por PR normal exact-SHA. Não há push direto em main, auto-certificação, READY produto-wide ou homologação automática de REV-003.

## Estados do scoreboard

- `insufficient_evidence`: observações insuficientes ou inválidas;
- `observing`: há evidência válida acumulando, sem candidatura;
- `candidate_temporal_stability`: critério estrutural de candidatura satisfeito, ainda não homologado;
- `regressed`: qualquer `proof_failed` válido;
- `inconclusive`: infraestrutura impediu inferência honesta.

Mesmo `candidate_temporal_stability` não é homologação automática. É o sinal estrutural para revisão adversarial e eventual decisão formal.

## Homologação temporal Linux x64 de 2026-12-12

O Backend homologou formalmente o subcritério de estabilidade temporal Linux x64 do perfil produtivo RuntimeManager após auditoria independente dos artifacts. Os fatos auditados são:

- seis `proof_pass` consecutivos em workflow runs agendados distintos: `47669035926`, `47903672201`, `48133023096`, `48406737542`, `48667700289` e `48899707465`;
- gaps entre `finishedAtUtc` de passes consecutivos: `28.0h`, `22.8h`, `26.6h`, `25.7h` e `24.7h`, todos acima do mínimo contratual de 20h;
- schema único `rev003-runtime-manager-productive-v1`, digest `sha256:9f6699f1859c64b6b0bd1d0ea8dc2529e8e4afde169f872d31d766eb44019773` e Kiri `0.3.0`;
- revalidação independente dos artifacts antes do scoreboard, zero `infrastructure_inconclusive` contado como passe e scoreboard artifact `16581434257` do run `48899707465`;
- caveat factual: o digest é pinning declarativo consistente passado pelo workflow, não amostragem independente da imagem.

Limites explícitos: esta homologação cobre apenas o subcritério de estabilidade temporal Linux x64 do perfil produtivo RuntimeManager. Ela não é homologação REV-003, não é `productWideReady`, não cobre hidden-view, convergência consumidor-final ou multiplataforma.
