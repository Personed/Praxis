# Análise de plataforma Kiri — Windows first-run e macOS para REV-003

Data: 2026-12-06. Esta análise registra medições de plataforma e não altera o estado de homologação. Ela formaliza limitações e caminhos de evidência para REV-002/REV-003, separando fatos observados de inferências. Os resultados medidos continuam registrados em [`kiri-bootstrap-assessment.md`](kiri-bootstrap-assessment.md) e [`rev003-evidence-assessment.md`](rev003-evidence-assessment.md).

## 1. Limitação upstream do Windows first-run

### Fatos observados

Nas execuções hospedadas `47594460439` e `47595447237`, os MSIs Windows x64/arm64 fixados foram instalados e o hash medido correspondeu ao pin. Mesmo assim, `kiri engine start` não subiu o engine: o próprio Kiri respondeu que ainda não estava configurado e pediu para abrir o aplicativo pelo menu Iniciar. No Windows x64 o WSL existia sem distribuição registrada; no Windows arm64 o próprio WSL reportou ausência de instalação. Não houve endpoint, pull ou container utilizável nesses hosts.

O código upstream v0.3.0 confirma que isso não é apenas erro do harness:

- [`crates/kiri-win/src/main.rs`](https://github.com/libracoder/kiri/blob/v0.3.0/crates/kiri-win/src/main.rs) calcula `setup::needed()` no primeiro uso ou quando a Linux do Kiri desaparece. Nesse caso a janela abre em setup mesmo quando `kiri-win` é iniciado com `--background`; o modo background só dispara o engine automaticamente quando **não** há setup pendente.
- [`crates/kiri-win/src/setup.rs`](https://github.com/libracoder/kiri/blob/v0.3.0/crates/kiri-win/src/setup.rs) descreve o first-run como um fluxo da janela: instalação de WSL com aprovação de administrador e possível reinício, escolha/instalação da Linux do Kiri, engine e ferramentas Docker. O progresso vive em `%LOCALAPPDATA%\Kiri\setup.json` para retomada.
- [`crates/kiri/src/setup_win.rs`](https://github.com/libracoder/kiri/blob/v0.3.0/crates/kiri/src/setup_win.rs) mostra que `kiri setup` no Windows cuida do contexto Docker em `%USERPROFILE%\.docker\config.json`; ele não é uma API headless completa de instalação de WSL, distribuição e engine.

### Por que não é contornável com automação honesta

O contrato do Praxis é preparação automática e auditável. Automatizar cliques em uma janela externa, escrever `setup.json` por engenharia reversa ou declarar sucesso depois de instalar somente o MSI não provaria esse contrato:

1. a janela pertence ao assistente upstream e pode exigir consentimentos, elevação, escolhas e reinício que pertencem ao sistema operacional/usuário;
2. escrever estado interno não versionado do Kiri simularia uma conclusão sem executar as etapas reais;
3. clicar no assistente mede automação de UI externa, não bootstrap headless suportado pelo produto;
4. reinício e mutações de WSL são ações de sistema com ownership compartilhado, não efeitos descartáveis de uma ReviewRun;
5. um smoke posterior bem-sucedido após intervenção manual não separa o que foi feito pelo instalador do que foi feito pela intervenção.

Portanto, na versão v0.3.0 observada, a saída correta continua sendo **bloqueio upstream explícito**. Isso não é veredito de que Windows jamais será suportado; é a constatação de que o pacote atual não oferece uma entrada headless qualificável para completar engine/runtime sem assistente.

### Caminhos upstream que poderiam destravar a prova

Qualquer caminho precisa existir no upstream ou ser contribuído e versionado antes de virar exigência de homologação. Flags ou arquivos inventados pelo Praxis não contam.

1. **Comando headless de setup de runtime**: uma entrada documentada, por exemplo equivalente conceitual a `kiri setup-runtime --non-interactive`, que instale/prepare WSL, distribuição Kiri e engine, com saída de máquina, códigos de erro, idempotência e retomada. Nome real depende do upstream.
2. **Separação de etapas com contrato**: comandos upstream para verificar requisitos, instalar/reparar WSL, criar a distribuição, instalar o engine e consultar checkpoints. O Praxis poderia então parar honestamente em `needs_system_action`/`reboot_required` quando o sistema exigisse consentimento ou reinício.
3. **Modo unattended suportado pelo MSI/app**: um mecanismo de instalação empresarial/CI documentado, incluindo propriedades MSI ou configuração versionada, que execute o mesmo setup sem janela e sem ignorar elevação ou reboot.
4. **API de capacidade e progresso**: leitura upstream tipada do estado de setup, em vez de depender do texto humano “Open Kiri from the Start menu first”. O Praxis precisa saber se o bloqueio é WSL ausente, distribuição ausente, engine não instalado, reboot pendente ou falha terminal.
5. **Documentação de ownership/limpeza**: contrato sobre o que é compartilhado do sistema, o que pode ser removido e o que nunca deve ser tocado por consumidores como o Praxis.

Até existir um desses caminhos em uma versão homologável, a prova Windows pode medir pacote/hash/instalação e classificar o first-run, mas não pode reivindicar bootstrap automático completo nem executar REV-003 como caminho produtivo Windows.

## 2. Viabilidade de runner macOS para prova multiplataforma REV-003

### Fatos observados

A [matriz hospedada atual do GitHub](https://github.com/actions/runner-images#available-images) inclui `macos-15-intel` para macOS x64 e `macos-15`/`macos-15-xlarge` para arm64, além de imagens macOS 26. A [documentação da imagem macOS 15](https://github.com/actions/runner-images/blob/main/images/macos/macos-15-Readme.md) também registra Parallels como componente disponível por download com system extension permitida; isso **não** prova, por si só, que o runner permita a virtualização exigida pelo Kiri.

Os resultados reais são mais úteis que a presença da imagem:

- no run `47595447237`, `macos-15-intel` instalou o DMG x64 notarizado e passou no smoke REV-002: engine, endpoint, pull por digest, container create/start/exec, volume/arquivo, rede e limpeza;
- no mesmo run, `macos-15` arm64 instalou o app notarizado e conseguiu responder parcialmente, mas a criação de container falhou com `this Mac does not support virtualization`; `doctor`/`info` positivos não bastaram;
- esses fatos estão consolidados em [`evidence/kiri-rev002-platform-probe-gh47595447237.json`](evidence/kiri-rev002-platform-probe-gh47595447237.json).

### Suporte upstream macOS

O upstream suporta macOS como host. O `kiri setup` de macOS cria contexto Docker apontando para o socket do Kiri, LaunchAgent, builder e integrações opcionais; a própria [documentação de CLI](https://docs.runkiri.com/cli/) diz que o engine funciona em terminal/script/CI sem depender da janela. O comando `kiri daemon` serve a Docker Engine API no socket e a VM pode iniciar no primeiro uso. Isso é compatível com uma prova CI headless, desde que instalação e setup estejam corretos e que o smoke real seja exigido.

Na arquitetura arm64, a [documentação upstream de imagens/Rosetta](https://docs.runkiri.com/docker/images/) diz que a VM é arm64 e que imagens somente amd64 podem rodar por Rosetta for Linux quando Rosetta está instalada; sem Rosetta, programas amd64 não iniciam. Isso é uma capacidade upstream, não evidência Praxis. A imagem REV-003 atual observada em produção é `linux/amd64`; portanto macOS x64 é o caminho natural inicial. Para macOS arm64, as opções honestas são publicar imagem multi-arch `linux/arm64` ou homologar explicitamente o caminho amd64-via-Rosetta em vez de presumir compatibilidade.

### Avaliação por alternativa

| Alternativa | Viabilidade atual | Decisão de prova |
| --- | --- | --- |
| `macos-15-intel` hospedado | **Viável como próximo candidato**. Já passou no smoke container-runtime REV-002 com o DMG x64. | Executar a mesma prova REV-003 amd64 nesse runner antes de qualquer claim mais amplo. |
| `macos-15` arm64 hospedado | **Não viável neste runner observado**. A virtualização necessária ao Kiri falhou na criação real do container. | Manter bloqueio do host; não repetir como se fosse prova pendente de software Praxis. |
| macOS arm64 self-hosted/development machine com virtualização funcional | Potencialmente viável, mas ainda não observado no harness atual. | Procurar host real, medir container smoke e só então testar imagem arm64 ou Rosetta. |
| macOS x64 self-hosted | Viável em princípio, mas o runner hospedado Intel já é evidência melhor por ser reproduzível em CI. | Usar como complemento somente se o hosted Intel ficar indisponível. |
| Docker genérico em macOS runner | Não é equivalente. REV-002/003 mede Kiri e seu endpoint; Docker preinstalado/Colima/Parallels não substituem o engine Kiri. | Não usar como prova de suporte Kiri. |

### Lacunas antes de uma execução REV-003 macOS

1. adaptar o orquestrador de prova para instalar/fornecer `ffprobe` no host macOS ou usar um mecanismo independente igualmente auditável; simplesmente confiar no validador dentro do mesmo container não fortalece a independência;
2. confirmar se a imagem REV-003 `linux/amd64` continuará sendo o único perfil, ou publicar digest multi-arch antes de tentar arm64;
3. registrar proxy/TLS/certificados e diferenças de path/Homebrew no relatório, sem transformar ausência de ferramenta host em pass;
4. exigir o mesmo fixture baseline + variante defeituosa, exportação antes da remoção, hashes/tamanhos, validação host-side e limpeza;
5. manter separado o resultado de cada combinação: macOS x64 passando não prova macOS arm64, Windows nem homologação multiplataforma completa.


## 3. Medições macOS x64 REV-003 de 2026-12-06

Depois da extensão inicial do harness, três execuções instrumentadas foram medidas sem alterar a imagem ou o fixture:

| Run | Resultado macOS x64 | Interpretação limitada |
| --- | --- | --- |
| `47605487646` | Isolamento completo passou (`container create/start/wait/export/cleanup`); prova falhou porque `baseline/video.webm` ficou com 0 bytes. `record stop` reportou encoder mais de 500 ms atrasado. | Suporte a isolamento existe quando o guest sobe; a falha observada foi encoding de vídeo. |
| `47606254625` | Isolamento completo passou novamente; prova falhou porque `baseline/video.webm` ficou com 0 bytes. `record stop` reportou pipe do encoder bloqueado por mais de 2 s. | Falha de mídia baseline repetida em 2/2 runs que chegaram à etapa de mídia. |
| `47606719485` | `container create` passou, mas `container start` falhou com `guest did not connect within 10 s`; cleanup passou. | Flake adicional de infraestrutura/virtualização do runner em 1/3 medições. |

Nos dois runs que produziram evidência, a variante defeituosa executada depois gerou vídeo válido (9.466 s e 10.266 s medidos por ffprobe), enquanto a baseline executada primeiro falhou a frio. Linux x64 passou REV-003 completo nos controles inspecionados. Portanto a hipótese principal é performance/instabilidade do runner macOS virtualizado, com componente frio-vs-quente ainda não separado. Isso não é homologação macOS e também não prova incapacidade permanente da plataforma.

A microfatia seguinte usou `--experiment encoding-warmup` somente no job macOS como experimento diagnóstico explícito: um vídeo curto de aquecimento rodava antes da ordem fixa baseline→defective e o relatório declarava a não-equivalência com o perfil Linux padrão. Nas duas tentativas autorizadas, o run `47608518329` chegou ao experimento, mas o próprio warm-up falhou com `Recording encoder fell more than 500 ms behind capture`, antes da baseline; o run `47609047620` falhou antes do experimento em `container start` com `guest did not connect within 10 s`. Portanto o warm-up a 30 fps não é uma mitigação utilizável nesse runner: quando o guest sobe, o encoder já falha no aquecimento; em outras tentativas a virtualização nem disponibiliza o guest. A conclusão de homologação é que o runner macOS x64 hospedado observado não tem disponibilidade/performance suficiente para a prova REV-003 browser+mídia no perfil atual. Qualquer redução de fps/carga seria um perfil macOS reduzido e não-equivalente, nunca substituição silenciosa da prova Linux.

## Conclusão operacional

- **Windows**: bloqueio upstream real e formalmente registrado. Não há contorno honesto em v0.3.0 para bootstrap completamente headless quando o first-run setup é necessário; a saída é contribuir/aguardar contrato upstream ou homologar explicitamente um caminho de sistema operacional preparado que não finja instalação automática.
- **macOS**: `macos-15-intel` é o candidato mais barato e já tem smoke REV-002 real positivo; a próxima prova multiplataforma REV-003 deve começar nele. `macos-15` arm64 hospedado está bloqueado pelo host observado e não deve ser tratado como evidência negativa definitiva do suporte upstream em hardware macOS real.

Nenhuma parte desta análise altera o estado `not_homologated` de REV-002/REV-003 nem autoriza READY produtivo.
