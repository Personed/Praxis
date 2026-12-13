# REV-003 hidden-view — critérios de estabilidade temporal

Este documento registra, antes do início da contagem, os critérios exatos da
sequência temporal de estabilidade do probe hidden-view REV-003. Eles não
alteram nenhum critério de prova do validator/oráculo: regulam apenas o que
conta como execução estável ao longo do tempo.

## Passe inicial oficial (não contado)

- [Run 49063775987](https://github.com/Personed/Praxis/actions/runs/49063775987),
  SHA exato `94e1f0c9ab075f8f48de9fbeecafa8c25f18614a`, é o primeiro
  `proof_pass` oficial end-to-end: workflow success, validação pós-escrita
  success, enforcement success, e revalidação independente local com
  `{ valid: true, errors: [] }`.
- Esse run **não conta** na sequência temporal: foi manual/diagnóstico e
  anterior ao registro destes critérios. Não é homologação nem estabilidade
  temporal.

## O que conta

1. Apenas runs `schedule` distintos do workflow
   `.github/workflows/rev003-hidden-view-probe.yml` contam. Runs
   `workflow_dispatch` (manuais/diagnósticos) nunca contam — mesmo quando
   repetidos imediatamente — e não invalidam a sequência; continuam úteis
   para diagnóstico contínuo.
2. Cada passo contado exige, cumulativamente:
   - workflow conclusion `success` no run agendado;
   - `proofOutcome: proof_pass` terminal no resultado da sonda;
   - os seis cenários canônicos completos e independentes;
   - validação pós-escrita da evidência dentro do próprio workflow;
   - artifact baixado e **revalidado independentemente** com
     `apps/desktop/scripts/validate-rev003-hidden-view-evidence.mjs` usando
     `<rawArtifactRoot>/evidence` como root;
   - `{ valid: true, errors: [] }` nessa revalidação independente.
3. Gaps: mínimo de **20 horas** entre os `finishedAt` de passes consecutivos
   contados. O jitter do scheduler do GitHub é absorvido por esse threshold,
   não por espaçamento estrito de 24h.
4. **N = 6** passes consecutivos satisfazendo todos os itens acima.
5. Workflow conclusion sozinha **não é evidência**: todo passo exige o pacote
   de artifact e a revalidação independente.

## Schedule normativo

- Cron exato: `17 6 * * *` — execução agendada diária às 06:17 UTC. Este
  documento é a fonte normativa do schedule para fins de contagem.
- A mudança de 06:00 para 06:17 UTC é puramente operacional: o GitHub
  documenta risco de atraso ou drop de execuções `schedule` concentradas no
  topo da hora, e o horário exato não é critério probatório. Nenhum critério
  probatório muda: apenas runs `schedule` distintos contam; N=6; gaps ≥20h;
  revalidação independente local de cada artifact; `proof_failed` agendado
  reinicia a contagem; `infrastructure_inconclusive` nunca conta e é
  documentado; dispatches manuais permanecem diagnósticos e não contam.
- Os runs elegíveis passam a ser os scheduled no novo horário a partir da
  mudança. O primeiro schedule de 06:00 UTC de 2026-12-13 ausente/dropado
  não conta nem reinicia sequência, porque nenhuma sequência havia começado.

## Invariantes de schema/artifact e pinning exato

- Plataforma: Linux x64 (`ubuntu-latest`, pacote Tauri x86_64).
- `rev003-hidden-view-ci-probe-result` schemaVersion 1.
- `rev003-hidden-view-evidence` schemaVersion 1 / evidenceKind.
- Os seis estados canônicos hidden (`tab_deselected`,
  `panel_suppressed_by_overlay`, `window_minimized`, `window_hidden`,
  `native_set_visible_false`, `conversation_switched`).
- Pinning exato existente: Node `24.21.0` (pinado em `actions/setup-node`).

## Superfícies explicitamente não imutáveis

- A toolchain Rust é `stable` — moving target, não pinning — e o cache de
  build não é pinning. Actions pinadas por major (`actions/checkout@v7` e
  congêneres) seguem o mesmo regime: não são invariantes da sequência.
  Mudanças nessas superfícies não afetam a contagem, mas são registradas
  factualmente quando observadas.

## Efeito de desvio de schema/pinning

- Um run agendado que viole as invariantes de schema/artifact ou o pinning
  exato **não entra** na sequência contada — não é passe, não é reinício por
  `proof_failed`, é simplesmente inelegível e deve ser documentado
  factualmente.
- Uma sequência homologável exige os 6 passes sob o **mesmo** schema/pinning.
  Se o schema/pinning mudar intencionalmente, a contagem recomeça e o novo
  baseline é documentado neste arquivo antes da nova contagem.
- Mudança ordinária de produto entre runs **não** invalida a sequência: o
  commit SHA de cada run contado é apenas registrado, sem efeito automático.

## Reinício e não-contagem

- Um `proof_failed` em run agendado **reinicia** a contagem: a sequência
  seguinte recomeça do zero.
- Um `infrastructure_inconclusive` **nunca conta** como passe e nunca pode
  preencher lacuna; não necessariamente reinicia a sequência, mas deve ser
  documentado factualmente com causa e artifacts antes de qualquer decisão
  de continuidade.

## Limite epistêmico

Satisfazer este critério estrutural produz no máximo **candidatura temporal**.
Não é homologação automática, não é READY, não é suporte multiplataforma e
não é homologação REV-003.
