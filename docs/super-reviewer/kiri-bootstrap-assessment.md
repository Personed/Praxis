# Avaliação REV-002/REV-003 — inventário Kiri e matriz candidata

Data: 2026-12-05. Fonte Persona reconciliada: `f0753e8b152ba6ea91cf12246134c0b7df171574`. A matriz de máquina está em [`kiri-compatibility-matrix.json`](kiri-compatibility-matrix.json). Nenhuma combinação abaixo está homologada ainda.

## Separação do caminho Persona

O Persona separa quatro responsabilidades que REV-002 precisa provar independentemente:

1. **pacote**: download oficial fixado por versão e SHA-256; no Windows, `msiexec /qn /norestart`; no Linux, pacote deb/rpm por gerenciador; no macOS, DMG assinado/notarizado;
2. **preparação de plataforma**: WSL2/distro no Windows, serviço systemd/socket no Linux, VM compartilhada no macOS;
3. **endpoint/capacidades**: socket Docker-compatible do Kiri e comandos `kiri` sem alterar contexto Docker global;
4. **prontidão funcional**: criação real de container, volume/arquivo, rede necessária e browser. Instalação ou resposta parcial do daemon não satisfaz esse item.

A implementação Windows do Persona baixa MSI 0.3.0 fixado por SHA-256 e espera `kiri info --format {{.OSType}} == linux`. Quando isso falha, ela abre `kiri-win.exe` e espera o assistente concluir a preparação. Isso é evidência de produto Persona, mas ainda não é prova Praxis de bootstrap sem interface.

## Achado real: doctor/info não bastam como readiness

Execução local em macOS arm64 nested VM, documentada em [`evidence/2026-12-05-kiri-macos-arm64-nested-vm.json`](evidence/2026-12-05-kiri-macos-arm64-nested-vm.json):

- DMG `Kiri-0.3.0-arm64.dmg` teve SHA-256 `efa89acd6fa0223b417a23d36e86eaa3f03c32f5ec348b15ab9a0ac703ef1282`;
- a app foi aceita por `spctl` como **Notarized Developer ID** e `codesign --verify --deep --strict` passou;
- `kiri doctor --json` reportou `engine.status=ok` e `ok=true`; `kiri info --format '{{.OSType}}'` retornou `linux`;
- mesmo assim `container create` falhou com `this Mac does not support virtualization`; os logs do engine mostraram `daemon VM did not boot` e `POST /containers/create status=500`.

Conclusão obrigatória para o contrato de readiness: **nenhuma homologação pode aceitar `doctor`, `info`, socket ou versão como prova final**. O gate precisa executar um smoke real de criação/inspeção de container no escopo descartável da revisão. Esta execução não rejeita suporte macOS; classifica apenas o host de teste como bloqueado por virtualização aninhada.

## Artefatos e assinatura

A matriz fixa URLs e SHA-256 esperados dos artefatos MSI, deb, rpm e DMG conhecidos. Cada prova real mede `sha256Measured` do pacote baixado e compara o resultado com o pin. Os dois DMGs foram aceitos como Notarized Developer ID. A inspeção Authenticode dos MSIs oficiais x64 e arm64 retornou `NotSigned` nos pacotes com SHA-256 correspondente ao pin. O caminho zypper do Persona permite RPM sem assinatura após a verificação SHA-256. [Inspeção dos pacotes em CI](evidence/kiri-rev002-platform-probe-gh47595447237.json)

## Estado por plataforma

Os artefatos deb x64 e arm64 e o DMG Intel têm `verified` para integridade, instalação e smoke do Kiri. A combinação `linux-x64-systemd-deb` está `partially_verified`, assim como Linux arm64 e macOS Intel. O RuntimeManager produtivo já teve uma execução REV-003 positiva e repetibilidade produtiva estreita em três jobs sequenciais nessa combinação, mas continuam faltando coexistência em host não efêmero, estabilidade temporal entre workflow runs separados, multiplataforma, hidden-view e homologação do consumidor final. O bloqueio do macOS arm64 corresponde ao runner hospedado que não oferece virtualização. As combinações Windows com WSL ausente ou incompleto estão bloqueadas no primeiro uso. A matriz de lançamento permanece vazia.

- Windows: prova obrigatória em WSL pronto sem janela Kiri, e prova separada de WSL ausente com autorização, checkpoint, reinício escolhido e retomada. Se a versão homologada não tiver entrada headless suficiente, o bloqueador upstream/contrato deve ser registrado; flags inexistentes e escrita não homologada em `setup.json` são proibidas.
- Linux: provar pacote/serviço/socket/permissões nos mecanismos declarados, com systemd, sem presumir que `kiri` group é seguro para usuários comuns.
- macOS: provar daemon/endpoint e container real em host com virtualização funcional. O resultado nested-VM acima é bloqueio do host de teste, não veredito de suporte.
- Coexistência: qualificar Kiri existente e Docker sem mudar contexto global, fazer prune ou tocar recursos alheios. O deploy Persona usa socket explícito `/run/kiri/docker.sock` ou CLI `kiri`; isso é compatível com a regra de endpoint explícito.

## Inventário REV-003 acoplado

O perfil `deploy/workspace.Dockerfile` usa Chromium, Xvfb/openbox e `AGENT_BROWSER_ARGS=--no-sandbox,--disable-dev-shm-usage`. O browser service Persona usa `agent-browser` com profile e downloads por workspace. `harness/evidence.ts` persiste screenshots e a configuração Playwright retém trace em falha. O fixture da REV-003 comprovou captura e exportação de vídeo e trace em Linux x64 após o bootstrap. A prova pelo RuntimeManager produtivo executou uma vez com sucesso nessa combinação no run `47601991362` e depois repetiu o caminho produtivo em três jobs sequenciais no run `47606964060`; isso fecha apenas a forma estreita de estabilidade produtiva Linux x64, sem READY produto-wide, estabilidade temporal entre workflow runs separados, multiplataforma, hidden-view ou homologação REV-003. [Avaliação de evidências REV-003](rev003-evidence-assessment.md)

## Harness executável REV-002

`apps/desktop/scripts/probe-kiri-bootstrap.mjs` é a primeira fatia executável do harness REV-002, com escopo explícito `container-runtime-only`. Ele baixa o pacote oficial, mede `sha256Measured` na execução, instala pelo mecanismo da plataforma, captura assinatura quando aplicável, inicia o endpoint pelo mecanismo declarado e só alcança `runtime-pass` depois de container create/start/exec real, round-trip de arquivo em volume, rede anexada e limpeza. `runtime-pass` não é homologação REV-002: browser, mídia e a matriz de aceite continuam não executados. No Windows também registra estado WSL e falha se processo de assistente/janela Kiri for observado. `--kiri-path` existe apenas para diagnóstico e nunca pode produzir `pass`, porque não prova pacote nem hash.

Validação local do harness em macOS arm64 nested VM: [`evidence/2026-12-05-kiri-probe-harness-macos-arm64-nested-vm.json`](evidence/2026-12-05-kiri-probe-harness-macos-arm64-nested-vm.json). O resultado foi `blocked/host-virtualization-unavailable`, com cleanup verdadeiro e sem passar por falso positivo de endpoint.

## Resultado real em CI: Linux x64 passa no runtime; Windows/macOS continuam não homologados

A execução revisada do workflow em `main` no run `47584601081` produziu o primeiro `runtime-pass` real REV-002: [`evidence/2026-12-05-kiri-rev002-linux-x64-runtime-pass-gh47584601081.json`](evidence/2026-12-05-kiri-rev002-linux-x64-runtime-pass-gh47584601081.json). O relatório sanitizado registra Ubuntu x64, pacote `kiri_0.3.0_amd64.deb` com SHA-256 medido igual ao pin, instalação pelo pacote, `host-access`, serviço systemd ativo, socket `/run/kiri/docker.sock`, `infoOSType=linux`, pull/inspeção do digest Alpine pinado, container create/start/exec, round-trip de arquivo em volume, rede anexada e limpeza. O escopo declarado permanece `container-runtime-only; browser and REV-003 media evidence not executed`.

Na mesma execução, Windows x64 permaneceu bloqueado: [`evidence/2026-12-05-kiri-rev002-windows-x64-blocked-gh47584601081.json`](evidence/2026-12-05-kiri-rev002-windows-x64-blocked-gh47584601081.json). O MSI instalou, mas `kiri engine start` falhou com “Kiri isn't set up yet. Open Kiri from the Start menu first”, sem endpoint, sem pull e sem container; WSL reportou nenhuma distribuição instalada. Esse bloqueio não pode ser contornado por cliques automatizados, porque isso falsificaria a evidência de bootstrap. A saída honesta é documentar a limitação ou usar somente um modo headless suportado upstream.

macOS x64 ficou enfileirado sem runner (`macos-13`) e macOS arm64 foi cancelado antes de receber runner (`macos-14`) nesse run. Nenhum resultado de execução macOS foi observado; essas combinações continuam não executadas/não homologadas. O `runtime-pass` Linux prova apenas a trilha container runtime naquela combinação exata, não homologação REV-002 completa nem qualquer capacidade browser/mídia REV-003.

### Rastreabilidade do run `47593222060`

O job Linux x64 aprovou bootstrap e o fixture REV-003 schema v2. Em Windows x64, o MSI fixado passou na comparação SHA-256 e a instalação terminou. O WSL reportou ausência de distribuição e `kiri engine start` pediu configuração no menu Iniciar. A inspeção Authenticode voltou com status vazio, de modo que a assinatura segue desconhecida. Pelo menos cinco entradas no journal exportado estavam vazias porque o probe persistia Promises antes de obter os resultados. [Execução do workflow](https://github.com/Personed/Praxis/actions/runs/47593222060)

O probe agora grava a saída e o código de saída de cada comando concluído. A inspeção Authenticode registra o status e o assinante em JSON e usa `unknown` quando a inspeção não produz um resultado. Os jobs macOS usam as imagens `macos-15-intel` e `macos-15` para manter os testes x64 e arm64 com imagens hospedadas disponíveis. [Imagens de runners do GitHub](https://github.com/actions/runner-images#available-images)

### Resultados do run `47594460439`

O workflow executou na revisão `81bc1714b3eb74cd856aef0772a72bb960fc3f96`. O job Linux x64 aprovou o bootstrap e o fixture REV-003. As três provas nativas produziram relatórios com SHA-256 do pacote igual ao pin e com os resultados dos comandos no journal. [Execução do workflow](https://github.com/Personed/Praxis/actions/runs/47594460439)

| Host | Resultado observado | Relatório |
| --- | --- | --- |
| Windows Server 2025 x64 | O MSI instalou. O WSL estava disponível sem distribuição registrada. O comando `engine start` exigiu o assistente de primeiro uso e o pipe nunca ficou disponível. A carga de `Microsoft.PowerShell.Security` falhou durante a inspeção Authenticode, que permanece `unknown`. | [Windows x64](https://github.com/Personed/Praxis/actions/runs/47594460439/artifacts/15964141954) |
| macOS 15 arm64 | `codesign` e Gatekeeper aceitaram o app notarizado. `container create` falhou com `this Mac does not support virtualization`, embora `doctor` e `info` respondessem. | [macOS arm64](https://github.com/Personed/Praxis/actions/runs/47594460439/artifacts/15963639919) |
| macOS 15 Intel | `hdiutil` montou `/Volumes/Kiri for Intel`, mas o parser rejeitou o nome com espaços. A execução terminou antes da cópia do app e do smoke. | [macOS x64](https://github.com/Personed/Praxis/actions/runs/47594460439/artifacts/15963548503) |

O código oficial de Kiri v0.3.0 usa `kiri setup` para preparar o contexto Docker no Windows. A inicialização da distribuição no primeiro uso pertence ao assistente de `kiri-win`, inclusive quando o binário é iniciado com `--background`. A prova Windows permanece bloqueada nessa versão até haver uma entrada upstream headless qualificável. [CLI Windows](https://github.com/libracoder/kiri/blob/v0.3.0/crates/kiri/src/setup_win.rs) [Inicialização do Kiri Windows](https://github.com/libracoder/kiri/blob/v0.3.0/crates/kiri-win/src/main.rs)

A matriz CI inclui Ubuntu 24.04 arm64 e Windows 11 arm64 para medir os pacotes oficiais nessas arquiteturas. A prova REV-003 continua no job Linux x64. [Imagens de runners do GitHub](https://github.com/actions/runner-images#available-images)

### Resultados do run `47595447237`

Na revisão `3e2d1ba7f7203954a64085b7c2ec918c104c36b5`, o bootstrap passou em Linux x64, Linux arm64 e macOS Intel. Os três relatórios mostram instalação, engine, container, arquivo em volume, rede e limpeza. A auditoria conferiu os seis ZIPs e verificou o volume `/probe` e a rede dedicada no JSON de `container inspect` dos jobs aprovados. [Execução do workflow](https://github.com/Personed/Praxis/actions/runs/47595447237) [Resumo auditado](evidence/kiri-rev002-platform-probe-gh47595447237.json)

No Windows x64, o WSL estava disponível sem distribuição registrada. No Windows arm64, o próprio WSL reportou ausência de instalação. Os dois MSIs instalaram, a inspeção Authenticode retornou `NotSigned` e o engine pediu o assistente de primeiro uso. O runner macOS arm64 instalou o app notarizado e bloqueou na criação do container por falta de virtualização. O estado de cada prova e o escopo observado estão na [matriz de compatibilidade](kiri-compatibility-matrix.json).

## Kiri v0.3.1 em Windows

A prova de 7 de dezembro de 2026 usou o candidato `10bbe26b125bc2c33d90981ffadba6ee3573fde9` em Windows Server 2025 x64 e Windows 11 arm64. Os dois MSI corresponderam aos hashes publicados, receberam `NotSigned` no Authenticode e instalaram com código 0. O x64 tinha WSL 2 sem distribuição registrada. O arm64 reportou WSL ausente. `kiri engine start` saiu com código 1 e pediu a abertura do Kiri pelo menu Iniciar nas duas arquiteturas. A execução bloqueou antes de criar container. [Dados e hashes](evidence/2026-12-07-kiri-rev002-v031-windows-gh47856173696.json) · [Run](https://github.com/Personed/Praxis/actions/runs/47856173696)

O ensaio usou uma branch de diagnóstico. A matriz e os artefatos selecionados para as demais provas continuam vinculados à v0.3.0. A prova de Windows com o engine já preparado, a aprovação nativa, o checkpoint de reinício e a retomada seguem na [REV-002](https://github.com/Personed/Praxis/issues/923).

## Próximas provas mínimas

1. usar o harness `apps/desktop/scripts/probe-kiri-bootstrap.mjs`, que exige container-create efêmero real, round-trip de volume, rede anexada, limpeza e `sha256Measured` antes de qualquer `verified`;
2. executar Windows x64/arm64 com WSL pronto e ausente em hosts reais ou runners equivalentes;
3. executar Linux x64/arm64 em distro/systemd declarada;
4. executar macOS arm64/x64 em hosts com virtualização funcional;
5. executar o workflow manual autorizado `.github/workflows/kiri-reviewer-proof.yml` nas combinações disponíveis e anexar os relatórios sanitizados;
6. repetir o caminho produtivo RuntimeManager em workflow runs separados para estabilidade temporal/continuous assurance, agora que a forma estreita de três jobs sequenciais já foi observada, sem editar a fatia macOS alocada a outro worker;
7. manter REV-003 multiplataforma/hidden-view/consumidor final como lacunas explícitas antes de qualquer homologação.
