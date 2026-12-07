# REV-009 — avaliação e contrato estrutural de artefatos duráveis

Data: 2026-12-05. Fonte normativa: issue [#928](https://github.com/Personed/Praxis/issues/928), contratos REV-001/002/003 e ledger estrutural REV-007 já integrados em main.

## Limite anti-fabricação

A fatia original de contrato entregou inventário, reconciliação contratual e validador estrutural executável. Naquela fatia, ela **não** implementava ArtifactStore, streaming/chunks, Range, ACL, quota, retenção, recuperação de importação, player, integração Kiri nem persistência após remoção de container. A implementação posterior é separada abaixo; zero itens são `verified` ou `homologated` de ponta a ponta.

Contrato ≠ prova. Um documento aceito pelo validador é apenas estruturalmente compatível; não evidência de importação real, digest medido, leitura parcial ou durabilidade após reinício/remoção.

## Inventário e reconciliação

| Área existente | Observação em main | Consequência para REV-009 |
| --- | --- | --- |
| REV-003 | Já exige vídeo finalizado/verificável, trace da mesma execução, sha256/bytes medidos e containment realpath no validador. | REV-009 compõe essas invariantes; não redefine prova de mídia nem enfraquece containment. |
| REV-007 | Já contrata `artifactRef` com `runId`, `attemptId`, `sourceSnapshotId`, digest, completude e storage key host-controlled. | REV-009 detalha importação durável/leitura/retenção e referencia a mesma proveniência. |
| Persona `attachments/files/evidence` | Inspiração para arquivos/evidências, mas com limites legado e sem contrato REV completo. | Adaptação futura precisa superar limite de 10 MiB por stream/chunks e IDs controlados pelo host. |
| Praxis deliverables/Tauri | Existem caminhos de entrega e configuração de webview. | Não há ArtifactStore REV-009, ACL de range ou viewer separado homologado. |
| `agent_events` | É journal/event store, não armazenamento de blobs grandes. | Contrato proíbe embutir blobs grandes no SQLite de eventos. |

## Invariantes contratuais principais

1. Todo artefato resolve `runId`, `attemptId` e `sourceSnapshotId`; `findingId` é opcional, mas quando presente pertence ao mesmo escopo.
2. IDs de artefato são controlados pelo host; paths de cliente/container nunca concedem acesso arbitrário.
3. Bytes são persistidos antes de metadados completos/publicação; importação é recuperável e idempotente por `artifactId`+digest.
4. Mídia longa usa stream/chunks, sem buffer integral em memória e sem blob grande no event store.
5. Digest e tamanho verificáveis a posteriori; hash inválido ou incompatível falha fechado.
6. Range/seek/download exigem autorização no escopo da revisão e nunca cruzam sessão/run.
7. Path traversal, symlink escape, tipo/tamanho/digest/origem incompatíveis e leitura sem autorização são rejeitados.
8. Retenção, quota, completude e limpeza de temporários são explícitas; quota excedida gera incompleto com motivo, nunca sucesso falso.
9. Original probatório é preservado; derivações de codec/transcode são artefatos filhos e não substituem o original.
10. Importação não envia mídia ao modelo automaticamente.

## Cobertura estrutural nesta fatia

| Pedido da #928 | Estado na fatia original de contrato |
| --- | --- |
| Metadados com run/finding/cenário/attempt/snapshot/tipo/tamanho/digest/completude/captura | Contrato e validador estrutural. |
| Stream/chunks para mídia longa | Contrato de importação e invariantes; sem implementação. |
| IDs host-controlled, path/digest/associação/escopo validados | Invariantes executáveis no validador. |
| Bytes antes de publicação, importação recuperável/idempotente | Máquina estrutural de estados de importação. |
| Range/download autorizado e viewer separado | Contrato de leitura; sem servidor real. |
| Quota/retention/completeness/temp cleanup/derivados | Contrato e fixtures estruturais. |
| AC-07 vídeo >10 MiB com range/digest | Fixture estrutural apenas; não é prova real. |
| AC-08 persistir após remover container/reiniciar | Apenas requisito de durabilidade; não executado. |
| AC-09 quota/falha parcial sem sucesso falso | Fixture estrutural incompleta; não executado. |
| AC-25 traversal/symlink/digest/ACL negados | Coberto por testes do validador estrutural. |


## Atualização de implementação parcial no host

A implementação posterior de `ReviewArtifactStore` passou a existir em main. Ela é uma implementação parcial do contrato, não uma prova REV-009 completa:

- implementado: importação por stream/chunks em staging privado, medição incremental de tamanho/SHA-256, publicação por hard link somente após os bytes, recuperação idempotente quando o blob verificado já existe, rejeição de quota máxima por import, leitura integral ou por intervalo por stream, confinamento do storage key host-controlled, reabertura com verificação de arquivo regular/digest e recusa de substituição por link/conteúdo alterado;
- executado localmente: ensaio real com WebM VP8 de 58.853.719 bytes, leitura de intervalo após reabrir SQLite e download integral com SHA-256 conferido;
- seguem na issue a prova com um vídeo grande exportado do Kiri, o servidor/viewer Range, a ACL produtiva, a retenção e limpeza operacional, a quota agregada e a prova após remoção do container e reinício do aplicativo.

Portanto o status machine-readable passa a ser `partial_host_store_implemented_not_homologated`. O contrato original continua normativo; a implementação parcial não reduz nenhuma invariante e não é evidência de ponta a ponta.

## Artefatos da fatia original de contrato

- `rev009-artifact-store-contract.json`: contrato canônico estrutural e fixtures válidos estruturalmente.
- `apps/desktop/scripts/validate-rev009-artifact-contract.mjs`: validador estrutural executável.
- `apps/desktop/scripts/validate-rev009-artifact-contract.test.mjs`: testes de aceitação estrutural e falhas obrigatórias.

## Importação e leitura no host

O `ReviewArtifactStore` escreve o stream em um diretório temporário privado, mede tamanho e SHA-256 e compara os valores com o manifesto antes de publicar no ledger. A chave do arquivo é derivada da revisão, do artefato e do digest. Uma interrupção após a gravação dos bytes permite concluir a publicação com o mesmo arquivo. A leitura resolve os metadados no escopo do run, snapshot e tentativa, verifica o arquivo regular e devolve um stream integral ou um intervalo de bytes. Uma substituição por link ou uma alteração de conteúdo é recusada.

Fontes que aceitam offset gravam blocos de até 1 MiB em uma área privada por revisão, tentativa e identidade do manifesto. Após uma interrupção, o host reusa os blocos já gravados e pede ao exportador os bytes a partir do primeiro bloco ausente. O bloco final é gravado após a confirmação de EOF no tamanho esperado. A publicação continua exigindo o SHA-256 integral. O coordenador do browser usa o offset ao reabrir o arquivo exportado. Os checkpoints ficam no host até a publicação, quando são limpos junto com o staging. A retomada depende de o arquivo de origem ou exportação equivalente seguir disponível.

Um ensaio local em Linux com Node 24.22.3 e FFmpeg 7.1.5 interrompeu a leitura de um WebM VP8 de 7 segundos, 1024 × 576 e 58.853.719 bytes. Após reabrir o SQLite, pediu a origem a partir de 3.145.728 bytes, leu 65.536 bytes no meio do arquivo publicado e conferiu o SHA-256 do download integral `b0d5c92db56c26e218f44be8875218c2d76b6ac8a2d85b7c03a4c256cfee65c7`. O processo de teste registrou 59.297.792 bytes de RSS máximo antes da importação e 164.601.856 bytes de pico ao final do ensaio.

```sh
fixture_dir=$(mktemp -d)
ffmpeg -hide_banner -v error -f lavfi -i testsrc2=size=1024x576:rate=24 \
  -vf noise=alls=70:allf=t+u -c:v libvpx -deadline realtime -cpu-used 8 \
  -g 1 -b:v 32M -threads 4 -t 7 "$fixture_dir/fixture.webm"
PRAXIS_REV009_VIDEO_FIXTURE="$fixture_dir/fixture.webm" npx vitest run \
  apps/desktop/src/main/agent/review-artifact-store.test.ts --silent=false \
  -t 'resumes a real local WebM'
```

O ensaio exercita o armazenamento local e a leitura pelo host. A retomada automática pelo aplicativo, a prova com mídia grande do Kiri, a retenção e a integração com o viewer continuam na [REV-009](https://github.com/Personed/Praxis/issues/928).

## Proveniência da captura

A referência do ledger inclui a sessão que executou a revisão, o cenário e a política de captura. O finalizador de captura bruta registra o cenário solicitado e a política `rev003-hidden-view-raw-v1` e mede os arquivos exportados por stream. O importador vincula esses campos à identidade do artefato para conferir reentregas e retomadas. A migração conserva valores nulos quando os campos eram desconhecidos. Achados continuam associados aos IDs dos artefatos no ledger, usando os mesmos bytes.

## Falhas de importação

O ledger registra falhas de quota, integridade e interrupção de transferência com o ID do artefato e a tentativa. A publicação inclui esses estados separadamente das referências importadas. A retomada conserva os checkpoints válidos. Quando os bytes completos são verificados e publicados, a mesma transação remove o estado de falha pendente. Os testes conferem a leitura do estado após reabrir o SQLite, a resolução após retomada e a presença de um artefato parcial junto da causa de quota de outro arquivo.

Depois de validar o manifesto e o confinamento de todos os caminhos, o coordenador de captura continua importando os arquivos independentes quando uma transferência falha. O resultado mantém a tentativa falha e inclui as referências que o host conseguiu verificar. No ensaio do coordenador, uma interrupção no vídeo permite gravar o trace, a captura de tela, o log e o manifesto antes de liberar a lease.
