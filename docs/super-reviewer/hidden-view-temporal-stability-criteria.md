# REV-003 hidden-view — critérios de estabilidade temporal

Este documento registra, antes do início da contagem, os critérios exatos da
sequência temporal de estabilidade do probe hidden-view REV-003. Eles não
alteram nenhum critério de prova do validator/oráculo: regulam apenas o que
conta como execução estável ao longo do tempo.

> Nota de ratificação: as regras finas de inconclusive/drop/manuais/
> versionamento deste documento estão pré-registradas permanentemente, antes
> do primeiro passe contável da sequência, no comentário de adjudicação
> Backend em
> [Personed/Praxis#1188 (comment 7687609660)](https://github.com/Personed/Praxis/issues/1188#issuecomment-7687609660);
> a semântica de ausência/delay de runs agendados está adjudicada em
> [Personed/Praxis#1188 (comment 7690661790)](https://github.com/Personed/Praxis/issues/1188#issuecomment-7690661790).
> Este documento é a sincronização normativa desses pré-registros; em caso de
> divergência textual, os comentários de pré-registro prevalecem até correção.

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
   repetidos imediatamente. Durante uma sequência de contagem ativa, runs
   manuais deste workflow ficam **proibidos**; diagnósticos manuais só são
   admitidos antes do início da sequência ou após homologação. O efeito de
   um manual que mesmo assim ocorrer está em "Runs manuais durante a
   sequência" abaixo.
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
  preencher lacuna. Ele **não reinicia automaticamente** somente quando a
  investigação factual separar documentadamente infraestrutura/probe/CI do
  comportamento de produto. O ônus é da separação: na dúvida, ou quando a
  separação não puder ser verificada, a sequência **reinicia**. Qualquer
  evidência comportamental de produto no episódio também **reinicia**. O
  gap de pelo menos 20h continua medido entre os `finishedAt` dos passes
  contados adjacentes, atravessando o episódio inconclusive.

## Ausência/drop de run agendado

- Ausência/drop de um run `schedule` não é passe nem `proof_failed` e não
  reinicia automaticamente; passes contados adjacentes podem continuar a
  sequência se o gap entre seus `finishedAt` for >= 20h.
- **Delayed `schedule` continua válido e contável quando aparece**: um run
  atrasado continua sendo um run `schedule` válido da sua ocorrência nominal
  e conta normalmente, desde que todos os critérios probatórios sejam
  satisfeitos. Uma ocorrência nominal só é definitivamente ausente se não
  aparecer até a próxima ocorrência nominal (cron + 24h).
- **Ausência não é `infrastructure_inconclusive`**: não existe episódio de
  medição — nada foi executado ou medido. O efeito é o de ausência neutra
  (não conta, não reinicia), mas a atribuição causal deve ser honesta.
- O label factual obrigatório de uma ausência confirmada é:

  > ausência não atribuída positivamente; evidência indireta de delay/drop
  > externo de scheduler; zero evidência de causa repo/probe/produto

  Nunca afirmar "drop de scheduler" como fato provado.
- Condição obrigatória: toda ausência deve ser investigada factualmente e
  cada documentação de ausência deve registrar essa verificação. Se a causa
  estiver no surface do próprio repositório/workflow — por exemplo regressão
  de configuração mergeada em `main`, YAML quebrado ou perda de permissões —
  a **reclassificação factual é obrigatória**: não é ausência neutra e deve
  ser tratada como `infrastructure_inconclusive` sob a regra de reinício
  acima. Somente ausência sem nenhuma evidência de causa repo/probe/produto,
  documentada factualmente, segue a regra neutra.

## Runs manuais durante a sequência

- Runs manuais deste workflow **nunca contam** como passes da sequência
  temporal e ficam **proibidos** durante uma sequência de contagem ativa.
- Se mesmo assim ocorrer um manual em `main` com inputs padrão produzindo
  `proof_failed` com cadeia de evidência íntegra, esse resultado
  **invalida/reinicia** a sequência exatamente como um `proof_failed`
  agendado: evidência positiva de violação não pode ser ignorada pelo
  mecanismo de dispatch.
- Manual em outro ref/configuração não padrão, ou com resultado
  inconclusive, é irrelevante para a sequência, embora deva ser documentado
  quando ocorrer.

## Versionamento do instrumento de medição durante a sequência

- O instrumento de medição deve permanecer constante dentro de uma série
  de medição. Os passes devem continuar sendo revalidados com os scripts
  do SHA inicial da sequência enquanto schema/pinning forem idênticos.
- Mudança material em validator, oráculo, contrato ou probe hidden-view
  durante a sequência exige documentação factual e **reinicia** a sequência
  no novo baseline, mesmo sem mudança formal de schema.
- Mudanças de produto fora dessas superfícies não invalidam automaticamente
  a sequência; o SHA exato de cada run contado é registrado.
- O pinning operacional inicial é o worktree exato
  `/home/ubuntu/praxis-4411` no SHA
  `4411e06a6a56281f75657758816fc8f5f0834f2d`, já usado para o diagnóstico
  manual pré-sequência.

## Limite epistêmico

Satisfazer este critério estrutural produz no máximo **candidatura temporal**.
Não é homologação automática, não é READY, não é suporte multiplataforma e
não é homologação REV-003.
