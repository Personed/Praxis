# Avaliação REV-003 — inventário de browser, vídeo, trace e exportação

Data: 2026-12-05, atualizada em 2026-12-06. Fonte Persona reconciliada: `f0753e8b152ba6ea91cf12246134c0b7df171574`. Estado: **três execuções browser/mídia schema v2 passaram sequencialmente em jobs Linux x64 independentes dentro de um workflow run, além da execução inicial isolada; o escopo continua estreito e sem homologação REV-003, READY produtivo ou suporte multiplataforma reivindicado**. O manifesto estrutural está em [`rev003-evidence-profile.json`](rev003-evidence-profile.json).

## Achados centrais

1. **O perfil de imagem ainda não é reproduzível por digest.** `deploy/workspace.Dockerfile` usa `node:24-bookworm-slim` como tag mutável para `NODE_IMAGE` e `WORK_IMAGE`. Os pacotes npm principais são fixados por versão, mas a base OCI e os pacotes apt/Chromium não têm digest/versão exata suficiente para um manifesto de homologação.
2. **A política Chromium é explícita e sensível:** `AGENT_BROWSER_ARGS=--no-sandbox,--disable-dev-shm-usage`, com Chromium em Xvfb/openbox e usuário `1000:1000`. Isso precisa permanecer documentado; recuperação automática não pode ampliar privilégio.
3. **Screenshots existem, mas não satisfazem REV-003.** `harness/evidence.ts` persiste imagens como evidência de tarefa. Não há ainda pacote único com assertivas, screenshots de checkpoint, vídeo finalizado, trace e relatório correspondentes à mesma execução.
4. **O stream do browser não é vídeo probatório.** `docs/browser-use.md` descreve streaming de viewport para visualização interativa, com acknowledgements e ritmo de frames. Não foi encontrado contrato de gravação durável, finalização, hash ou reprodução até o checkpoint final.
5. **A gravação Cua existe, mas não prova browser.** As tools `get_recording_state`, `start_recording` e `stop_recording` aparecem como manutenção oculta; além disso o browser viewer explicitamente não usa desktop capture. Não há contrato REV-compatible de arquivo final/exportação.
6. **Trace Playwright existe apenas nos testes do produto.** `playwright.config.ts` usa `trace: "retain-on-failure"` para a suíte web do produto, não para um runner de revisão em Kiri.
7. **Exportação antes da remoção é só infraestrutura parcial não provada.** O volume `/home/persona` pode preservar um pacote escrito nele, mas `DockerComputer.rebuild()` remove o container com `--force` e não existe contrato de flush/exportação/manifesto de evidências. Evidência fora do volume é perdida; persistência do pacote REV-003 está unproven.
8. **Rede restricted não é candidata inicial em Kiri.** O próprio `DockerComputer.checkNetwork()` rejeita `restricted` em Kiri porque a bridge exigida não é suportada; o perfil inicial deve usar `none` ou `web` explicitamente.

## Consequência para o desenho do fixture

O fixture `persistence-after-reload` precisa nascer fora da lógica de produto, em harness mínimo adaptável. A variante defeituosa não é um teste opcional de desenvolvimento: ela integra a prova em toda execução, para demonstrar que o runner detecta defeito:

- baseline: grava valor determinístico em storage durável da página, recarrega e afirma presença;
- variante defeituosa: mesmo fluxo com mutação/assertiva divergente que deve falhar de forma determinística;
- política obrigatória: baseline e variante defeituosa são exercitados em **toda** execução de prova; um runner que nunca viu a variante falhar não provou detecção de defeito;
- execução em browser real dentro do container Kiri;
- evidências exportadas para volume/host antes de stop/removal;
- hash/tamanho de cada artefato registrados depois do fechamento do browser/contexto;
- vídeo precisa ser reproduzido até depois do checkpoint final, não apenas existir;
- trace e relatório precisam carregar o mesmo runId/attemptId/snapshotId.

## Contrato executável de artefatos

`apps/desktop/scripts/validate-rev003-evidence.mjs` define a validação estrutural do pacote de evidências. Ela exige exatamente baseline + variante defeituosa em toda execução, ambiente com digest OCI `sha256:` explícito, exportação antes da remoção do container, artefatos com hash/tamanho/runId/attemptId, vídeo finalizado/reproduzível e trace da mesma execução. Na versão 2 do contrato, implementada nesta fatia mas ainda não executada em Kiri, o validador também recalcula no host os assertions a partir das observações brutas do relatório e mede a duração do vídeo independentemente com ffprobe. O validador rejeita pacotes incompletos; ele **não** executa browser nem constitui prova real.

## Runner estrutural

`apps/desktop/scripts/rev003-runner.mjs` é o harness estrutural completo da fatia: sobe fixture loopback `persistence-after-reload`, executa baseline e variante defeituosa em sessões separadas de `agent-browser` 0.39.4, usa Chromium real, inicia vídeo antes das ações, captura screenshot do checkpoint final antes de parar a gravação, finaliza vídeo e trace, re-mede artefatos, grava `manifest.json`/`validation.json` e falha fechado sem digest OCI, versão Kiri ou ffmpeg/ffprobe. O runner exige executar dentro do container Linux Kiri; ele não fabrica identidade de ambiente e exige que o orquestrador externo forneça `imageDigest`/`kiriVersion`. A imagem Persona inventariada não instala ffmpeg; portanto o perfil mínimo precisa adicioná-lo ou a prova ficará bloqueada antes do browser.

Este harness deixou de ser apenas artefato de engenharia depois da execução real descrita abaixo, mas continua sem ser evidência de homologação. O primeiro `runtime-pass` REV-002 real foi observado separadamente em Linux x64 no run `47584601081`.


## Integração RuntimeManager implementada, ainda não executada em Kiri real

O RuntimeManager REV-004 agora executa o runner acima a partir do digest OCI pinado: cria um volume nomeado externo ao container, cria o container de evidência com rede `none`, root filesystem read-only, capabilities removidas, `no-new-privileges`, usuário `1000:1000` e `/tmp` tmpfs, aguarda o encerramento observado do container, copia `/evidence` para um diretório host único antes da remoção do container e exige `manifest.json` presente no export; o volume e o host export são referenciados no readiness. A decisão READY continua fail-closed, mas ainda não houve execução real desse caminho RuntimeManager em Kiri. O comando in-container executa `rev003-runner.mjs` e, somente em caso de sucesso, `validate-rev003-evidence.mjs` contra o mesmo `/evidence`.

A mutação longa fica journalada enquanto o container executa. Cancelamento, timeout sem saída observada ou perda de observação marcam `outcome_unknown`; reconciliação pode observar `Running/ExitCode` do container sem replay automático. Testes unitários usam executor fake e provam apenas fluxo/estado/comandos esperados. **Nenhuma execução Kiri/browser/mídia real ocorreu nesta integração; ela não satisfaz nenhum AC REV-003 e não é homologação.** READY tornou-se estruturalmente alcançável somente quando uma execução Kiri real produzir e validar o pacote completo; qualquer falha ou ausência de observação continua fail-closed.

Na fatia de convergência produtiva, o worker single-flight foi movido para `modus-kiri-runtime::preparation` para ser o mesmo código usado pelo boundary reverse-RPC e pelo harness auditável `kiri-runtime-proof`. O workflow de estabilidade agora inclui um job Linux x64 que compila esse harness, executa uma admissão real `ensureReady` no RuntimeManager produtivo, exige estado `ready` sem mutações incertas e revalida no host o `manifest.json` exportado. Esse job ainda **não executou**; ele é somente o caminho de evidência preparado e não altera o escopo não homologado.

## Harness CI de execução real implementado; primeira execução Linux passou

`apps/desktop/scripts/probe-rev003-kiri-evidence.mjs` agora é o orquestrador externo da primeira prova REV-003 em Linux x64. Ele é executado no workflow REV-002 somente depois do `runtime-pass` de bootstrap na mesma máquina Ubuntu, lê a imagem/digest exclusivamente de `rev003-evidence-profile.json`, verifica `RepoDigests` e plataforma após o pull, cria volume/container com rede `none`, root filesystem read-only, capabilities removidas, `no-new-privileges`, usuário `1000:1000` e `/tmp` tmpfs, aguarda saída terminal com observação cruzada de `wait`/`inspect`, copia `/evidence` antes da remoção e valida o pacote exportado no host. O resultado `rev003-browser-media-pass` exige exit zero, exportação comprovadamente após estado terminal, validação host completa e limpeza; qualquer lacuna vira falha ou bloqueio, nunca READY.

Esse harness executou em Kiri real no run `47587751860` e produziu `rev003-browser-media-pass` na combinação Linux x64, Kiri 0.3.0, Chromium 156.0.8078.114 e imagem `sha256:69a4a54f7445bf3c15aaf604fbcb43eaa09b73f8a99ab208b40c7155640547f6`. O relatório externo está em [`evidence/2026-12-06-kiri-rev003-linux-x64-browser-media-pass-gh47587751860.json`](evidence/2026-12-06-kiri-rev003-linux-x64-browser-media-pass-gh47587751860.json); a verificação independente posterior está em [`evidence/2026-12-06-kiri-rev003-linux-x64-post-verification-gh47587751860.json`](evidence/2026-12-06-kiri-rev003-linux-x64-post-verification-gh47587751860.json). Os oito artefatos tiveram hash/tamanho conferidos, os vídeos VP8 foram reproduzidos por ffprobe e o frame final de cada vídeo correspondeu ao screenshot final com SSIM `0.999946`/`0.999940`. Isso é evidência real de uma execução, não substitui a convergência RuntimeManager/produto e não homologa REV-003: não há prova multiplataforma, estabilidade multi-run, independência de view oculta nem UX/produto.

## Contrato v2 publicado e executado

A versão 2 do runner ampliou o fixture para uma interação determinística mais longa: dois increments, preenchimento de nota, checkbox e scrolls com pausas visíveis antes do checkpoint final. O relatório v2 grava observações brutas `firstLoad`/`afterReload`/`finalCheckpoint`; a validação host-side recalcula `initial-write`, `persistence-after-reload` e `interaction-checkpoint` sem confiar nos outcomes gerados pelo runner, além de exigir vídeo com pelo menos dois segundos medidos independentemente. Esse contrato foi publicado no digest schema v2 e executado em Kiri nas provas descritas abaixo.


## Digest schema v2 publicado e primeira execução Kiri observada

O digest schema v2 `sha256:9f6699f1859c64b6b0bd1d0ea8dc2529e8e4afde169f872d31d766eb44019773` executou em Kiri Linux x64 no run `47593222060` e produziu `rev003-browser-media-pass` com validação host-side válida. O relatório externo está em [`evidence/2026-12-06-kiri-rev003-schema-v2-linux-x64-browser-media-pass-gh47593222060.json`](evidence/2026-12-06-kiri-rev003-schema-v2-linux-x64-browser-media-pass-gh47593222060.json); a verificação independente posterior está em [`evidence/2026-12-06-kiri-rev003-schema-v2-linux-x64-post-verification-gh47593222060.json`](evidence/2026-12-06-kiri-rev003-schema-v2-linux-x64-post-verification-gh47593222060.json). Os 8 artefatos tiveram hash/tamanho conferidos, os assertions foram recalculados independentemente a partir das observações brutas, os vídeos mediram 3.166s/3.2s por ffprobe e os frames finais corresponderam aos screenshots com SSIM `0.999887`/`0.999886` após corte da linha extra do frame de vídeo. Isso fecha estruturalmente as lacunas de assertions host-verificáveis e duração representativa para uma execução Linux x64, mas **não homologa REV-003**: continuam sem prova multiplataforma, estabilidade multi-run, independência de view oculta e convergência RuntimeManager/produto. A passagem anterior no run `47587751860` permanece histórica do schema v1.

## Estabilidade estreita: três jobs sequenciais passaram

`.github/workflows/kiri-rev003-stability.yml` executou no run `47594967269` três provas REV-003 sequenciais em três jobs Ubuntu hospedados separados (`linux-x64-deb-run-1` → `run-2` → `run-3`). Cada job repetiu bootstrap Kiri com `runtime-pass`, instalou ffprobe no host, executou o digest schema v2 pinado e exportou artefatos próprios; os três jobs terminaram com `rev003-browser-media-pass` e sem falha na cadeia.

A verificação independente posterior está em [`evidence/2026-12-06-kiri-rev003-schema-v2-stability-linux-x64-post-verification-gh47594967269.json`](evidence/2026-12-06-kiri-rev003-schema-v2-stability-linux-x64-post-verification-gh47594967269.json). Ela reexecutou o validador localmente nos três bundles, conferiu 24/24 hashes/tamanhos de artefatos, recalculou os ids/outcomes dos 18 assertions a partir das observações brutas, mediu vídeos entre 2.9s e 3.3s com ffprobe, contou traces Chrome não vazios e obteve SSIM mínimo `0.999884` entre frame final e screenshot após o corte da linha extra do vídeo. Os relatórios externos das três provas e dos três bootstraps estão copiados em `docs/super-reviewer/evidence/` com sufixo `gh47594967269`.

Escopo obrigatório: são três execuções sequenciais em jobs frescos, mas dentro de **um único workflow run e uma única revisão**. Isso é evidência estreita de repetibilidade operacional em Linux x64, não estabilidade temporal entre workflow runs independentes, não prova multiplataforma, não prova hidden-view, não prova convergência RuntimeManager/produto e não homologa REV-003.

## Estado de aceite

Nenhum AC de REV-003 está integralmente homologado no escopo final. As execuções Linux x64 acima são evidência positiva para partes do fixture/artefatos/captura/exportação nessa combinação e para repetibilidade estreita em três jobs sequenciais, mas não fecham o critério completo. Em particular, AC-06 (ocultar view/trocar conversa não interrompe captura) permanece **unproven**: o stream interativo pode ser independente da execução, mas não há evidência de captura durável contínua quando não há viewer.

## Próxima fatia segura

As próximas lacunas são independência de view oculta, convergência da mesma prova com o RuntimeManager/produto, multiplataforma e estabilidade temporal em workflow runs separados. Também continua válido fortalecer a validação automatizada de frame final/correlação de trace para não depender de booleanos gerados pelo próprio runner. Nenhuma dessas lacunas pode ser compensada por repetição adicional no mesmo workflow run.

## Perfil de imagem Praxis definido e exercitado em Linux x64

A fatia `apps/desktop/rev003-image/` define o menor perfil candidato do runner REV-003: base `node:24-bookworm-slim` por digest OCI, snapshots Debian congelados, `agent-browser` 0.39.4 por lockfile npm, Chromium/Xvfb/Openbox e ffmpeg/ffprobe, usuário `1000:1000`, política explícita `--no-sandbox,--disable-dev-shm-usage` e saída `/evidence`. Isso continua sendo apenas perfil reproduzível com build smoke, uma execução inicial browser/mídia e três execuções sequenciais de estabilidade estreita observadas: **nenhum AC está integralmente homologado**. A publicação GHCR main-only da imagem schema v1 executou no run 47577242136 e produziu o digest antigo `sha256:69a4a54f7445bf3c15aaf604fbcb43eaa09b73f8a99ab208b40c7155640547f6`; a primeira execução Kiri/browser no run `47587751860` vale apenas para esse digest/schema v1. A imagem schema v2 foi publicada no run 47591396091 como `ghcr.io/personed/praxis-rev003-evidence@sha256:9f6699f1859c64b6b0bd1d0ea8dc2529e8e4afde169f872d31d766eb44019773` e passou no smoke offline de comandos e depois executou browser/Kiri no run `47593222060` e nos três jobs do run `47594967269`; ela não herda a evidência do digest anterior como prova inicial e, mesmo com essas execuções, não autoriza READY produtivo nem homologação REV-003.
