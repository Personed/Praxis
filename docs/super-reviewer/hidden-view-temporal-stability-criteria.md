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

## Invariantes de schema/pinning

- Plataforma: Linux x64 (`ubuntu-latest`, pacote Tauri x86_64).
- `rev003-hidden-view-ci-probe-result` schemaVersion 1.
- `rev003-hidden-view-evidence` schemaVersion 1 / evidenceKind.
- Os seis estados canônicos hidden (`tab_deselected`,
  `panel_suppressed_by_overlay`, `window_minimized`, `window_hidden`,
  `native_set_visible_false`, `conversation_switched`).
- Pinning de ferramenta já presente no workflow (ex.: Node 24.21.0,
  toolchain Rust estável com cache).
- O commit SHA de cada run contado é registrado. Mudança ordinária de produto
  entre runs **não** invalida automaticamente a sequência; a invariante é o
  schema/pinning acima, não o SHA.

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
