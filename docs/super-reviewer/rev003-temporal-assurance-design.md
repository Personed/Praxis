# REV-003 temporal assurance — design

Data: 2026-12-06. Estado: `implementation_initial_no_temporal_evidence`. Este documento acompanha `rev003-temporal-assurance-contract.json` e a implementação inicial do workflow/scoreboard; ainda não existe evidência temporal acumulada nem homologação.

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

Mesmo `candidate_temporal_stability` não é homologação. É apenas o sinal estrutural para revisão adversarial e eventual decisão formal.
