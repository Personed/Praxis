# ADR SEC-03 — contrato produtivo de CDP

Data: 2026-12-04  
Status: contrato implementado nas fatias B–G; reexecução diferencial independente em main pendente

## Contexto

A mitigação atual de `browser_cdp` é TypeScript e vive na borda da tool do agente. Ela permite domínios CDP inteiros e bloqueia apenas alguns métodos de cookie. A API Rust criada como referência em L5-C2 reproduz essa política, mas ainda não é consumida pela produção.

Essa política não é suficiente como contrato produtivo: métodos desconhecidos ou futuros dentro de domínios permitidos são admitidos por default; há métodos já existentes com impacto em filesystem local, cookies/sessão, rede, persistência e enfraquecimento do browser; a classificação `readOnly` por prefixo lexical não representa sensibilidade nem impacto; eventos CDP brutos podem expor headers/cookies; e a validação não está na fronteira de transporte.

Este ADR fixa o contrato antes da integração produtiva. Nenhuma implementação pode abrir código de uma fatia posterior antes da anterior estar fechada, salvo a paralelização explicitamente permitida de B e C após este ADR.

## Decisões de threat model

### D1 — Fronteira: tab inteira

A fronteira de isolamento é a **tab inteira**, incluindo OOPIFs/child frames da mesma tab.

`Runtime.evaluate` já confere capacidade total dentro do contexto da página; tentar um isolamento forte por frame seria teatro. Ainda assim, um `sessionId` child só é válido quando tiver sido emitido pela mesma `CdpSession` da tab resolvida. Isso deve ser enforced explicitamente; não é um invariante implícito do transporte.

### D2 — `Runtime.evaluate` é capacidade máxima dentro da página

`Runtime.evaluate` é admitido como capacidade máxima dentro da página e classificado como `ExecuteScript`. Quando a UX de approval classificar a ação como perigosa, a aprovação deve ser por payload exato, com hash/conteúdo byte-idêntico ao que será executado.

O contrato **não alega confinamento same-origin**. Ele documenta e protege especificamente:

- filesystem do host;
- cookie store browser-wide;
- targets externos à tab;
- downloads;
- persistência cross-navigation.

### D3 — Leitura de página é normal; leitura credencial não é livre

Leitura sensível de conteúdo da página — screenshot, snapshot DOM e `getResourceContent` — é capacidade normal do agente e não exige approval por si só, porque inspeção da página é função central da automação.

Leitura de classe credencial é diferente: cookies, postData, response bodies autenticados e headers de autenticação são estruturalmente negados ou exigem o nível máximo de approval quando uma exceção for explicitamente contratualizada. Nunca são leitura livre.

### D4 — Localhost/rede privada em navegação é permitido

Navegação CDP para localhost/rede privada é **permitida** por decisão explícita. O browser embutido é uma superfície interativa do usuário: o agente pode navegar onde o usuário navegaria, inclusive dev servers locais.

Essa decisão diverge conscientemente de `web_fetch`, que é uma ferramenta autômoma de rede e tem política SSRF mais restritiva. A divergência é de design, não acidente.

D4 não se aplica a métodos de fetch programático. Esses são negados integralmente por P2.

### D5 — Catálogo pinado à versão do Chromium empacotado

O catálogo exact-method é pinado à versão do Chromium empacotado pelo Electron corrente. Todo bump de Electron exige reauditoria do catálogo.

O processo obrigatório é:

1. registrar no catálogo a versão Chromium/Electron para a qual ele foi auditado;
2. no CI, uma checagem estrutural mínima compara a versão registrada no catálogo com a versão Chromium do Electron empacotado;
3. divergência falha o CI até que o catálogo seja reauditado ou a versão seja conscientemente atualizada;
4. métodos novos ou não reconhecidos permanecem negados durante a reauditoria.

## Proibições vinculantes

O catálogo exact-method nega por default tudo que não estiver catalogado. Além dessa regra geral, as classes abaixo são proibidas explicitamente.

### P1 — File input/drag-drop com paths locais

- `DOM.setFileInputFiles`: **DENY incondicional**.
- `Input.dispatchDragEvent`: **DENY** quando `params` contiver `data.files` não vazio.

O browser não pode tocar filesystem do host por paths locais.

### P2 — Fetch programático fora de navegação

São **DENY**:

- `Network.loadNetworkResource`;
- `Network.fetchSchemefulSite`;
- `Network.replayXHR`;
- `Network.getRequestPostData`;
- `Network.getResponseBody`;
- `Network.streamResourceContent`.

`Network.getResponseBody` é leitura de resposta autenticada e, por D3, pertence à classe credencial.

### P3 — Cookie/session tampering e browser-wide state

São **DENY** todos os métodos de mutation/deleção de cookie em qualquer domínio, incluindo, sem limitação:

- leitura/mutation/deleção de cookies por APIs CDP;
- `Network.clearBrowserCache`;
- device-bound sessions;
- `Network.setCookieControls`;
- `Emulation.setDocumentCookieDisabled`.

Browser-wide state é intocável pelo agente por raw CDP.

### P4 — Persistência cross-navigation

São **DENY**:

- `Page.addScriptToEvaluateOnNewDocument`;
- `Page.addScriptToEvaluateOnLoad`;
- `Runtime.addBinding`;
- métodos mutadores de compilation cache.

Persistência além da navegação aprovada é exatamente uma das propriedades que D2 promete proteger.

### P5 — Enfraquecimento de browser/página

São **DENY**:

- `Page.setBypassCSP`;
- `Page.setDownloadBehavior`;
- automação SPC/RPH;
- `Page.crash`;
- `Page.close` via raw CDP;
- interceptação ou bypass de service worker.

Fechamento de tab deve passar pelo contrato/classificação de `browser_tabs`, não por raw CDP.

### P6 — Eventos brutos

É proibido expor buffer bruto de CDP em `browser_events`.

Somente uma projeção tipada e redatada pode ser exposta. Headers, cookies, postData, bodies e internals de session/frame devem ser removidos antes de qualquer exposição ao agente. Evento sem projeção tipada não é exposto.

## Estrutura exigida

### E1 — Catálogo exact-method fail-closed, versionado e multidimensional

A fonte de verdade é um catálogo exact-method:

- método não catalogado = **DENY**;
- isso inclui métodos dentro de domínios permitidos;
- isso inclui métodos que versões futuras do Chromium inventarem;
- a classificação multidimensional é por método no catálogo.

A heurística lexical de `readOnly` é removida como fonte de verdade de segurança. Se algum fallback lexical existir, ele pode servir apenas a UX e nunca pode alterar admission, approval ou classificação de segurança.

A classificação por método deve representar, no mínimo:

- mutability;
- sensitivity;
- impactos em filesystem/credenciais/rede/persistência/downloads/targets;
- necessidade de approval;
- razão estruturada de allow/deny.

### E2 — Input completo na decisão

A decisão recebe input completo:

- `method`;
- `params` estruturados;
- contexto de target;
- contexto de caller;
- versão/contexto de protocolo necessário à decisão.

`method + url` é estruturalmente insuficiente e não pode ser a assinatura produtiva final.

A decisão deve ser pura, sem I/O nem estado global, com vetores positivo/negativo compartilhados entre TypeScript e Rust.

### E3 — Enforcement na fronteira de transporte

A validação deve ocorrer imediatamente antes de `debugger.sendCommand`, na fronteira de transporte.

Deve haver um canal interno privilegiado explícito e tipado para comandos internos como `Target.setAutoAttach` e enables de domínio. Esse canal não pode ser usado pelo agente.

`sendBrowserCdp` deve falhar fechado mesmo quando chamado diretamente fora da tool. Toda decisão allow/deny deve produzir telemetria estruturada por método e razão.

### E4 — URL e navegação

A validação de URL usa parser completo, não prefixo.

`about:*` é restrito a `about:blank` exato. Qualquer exceção adicional exige probe no browser real antes de ser catalogada.

A validação se aplica a todo método admitido que inicie navegação ou fetch, não apenas `Page.navigate`. Métodos de fetch programático permanecem negados por P2.

## Ordem de implementação

1. **Fatia A — este ADR**: docs-only.
2. **Fatia B — catálogo e negações no TS vivo**.
3. **Fatia C — API Rust production-intent**.

B e C podem paralelizar somente depois que este ADR estiver mergeado.

4. **Fatia D — enforcement na fronteira e target/session scoping**.
5. **Fatia E — URL/navigation/fetch validation**.
6. **Fatia F — classificação multidimensional, approval e eventos redatados**.
7. **Fatia G — migração produtiva e reexecução diferencial**.

D, E e F só começam depois de B mergeada. SEC-03 só se torna candidato a validado com G completo e a reexecução diferencial independente limpa.

## Critérios de done por fatia

### Fatia B

- catálogo exact-method implementado no enforcement TypeScript vivo;
- vetores compartilhados cobrem todos os métodos proibidos de P1–P5, com positivo e negativo;
- CI verde;
- zero regressão nos fluxos existentes de browser tools;
- E2E browser tools passando.

### Fatia C

- API Rust production-intent recebe input completo e implementa decisão pura equivalente ao catálogo;
- vetores compartilhados exercitam Rust e enforcement TS vivo;
- documentação identifica claramente se a API é referência ou já production-consumed.

### Fatia D

- teste adversarial chama `sendBrowserCdp` diretamente, bypassando a tool, com método proibido e recebe DENY;
- `sessionId` estrangeiro/forjado recebe DENY;
- comandos internos legítimos passam apenas pelo canal interno tipado;
- telemetria estruturada allow/deny existe.

### Fatia E

- URLs são validadas por parser;
- `about:*` fica restrito a `about:blank` salvo exceção probada em browser real;
- todo método admitido que inicie navegação/fetch passa pela validação;
- vetores cobrem malformed URL, esquemas proibidos e navegação localhost permitida por D4.

### Fatia F

- classificação de segurança vem do catálogo, não de heurística lexical;
- approval usa payload exato para execução de script;
- fixture prova que `browser_events` não vaza cookie/header mesmo quando o evento CDP bruto os contém, usando evento sintético com segredo e verificando redaction;
- eventos sem projeção tipada não são expostos.


#### Implementação da Fatia F

- `cdp-method-catalog.json` carrega classificação explícita por método exato: `mutability`, `sensitivity`, seis dimensões booleanas de impacto, `approval.required`, `approval.payloadMode` e `allowReason`.
- `browser_cdp` usa `approval.required` do catálogo. O fallback lexical permanece apenas como conveniência de UX em `cdpMethodIsReadOnly` e é derivado do catálogo; admission/approval não usam prefixo de verbo.
- A aprovação de execução de script usa snapshot byte-idêntico de `event.input` e bloqueia qualquer mutação antes da execução; `Runtime.evaluate` e `Runtime.callFunctionOn` são catalogados com `payloadMode: "exact"`.
- `browser_events` drena somente `RedactedCdpEvent` produzido por projeções tipadas em `cdp/events.ts`. O payload bruto nunca é copiado para o buffer exposto; eventos sem projeção retornam `undefined` e não entram no buffer.
- `apps/desktop/src/main/browser/cdp/fixtures/cdp-event-redaction.json` contém eventos sintéticos com marcadores fictícios de cookie, Authorization, postData, body e screencast. Os testes da sessão e da fronteira `browser_events` verificam que nenhum marcador nem identificadores internos de request/frame/session aparecem na saída.

### Fatia G

- wiring produtivo consome a decisão final na fronteira;
- E2E controlled-browser prova que métodos críticos são bloqueados antes do WebContents;
- reexecução diferencial SEC-03 independente em main está limpa.

#### Implementação da Fatia G

- O host Rust/Tauri inicia um reverse-RPC loopback autenticado por token para `cdp_policy.decide`. As credenciais são passadas somente ao sidecar, capturadas no arranque e removidas de `process.env` e de ambientes filhos.
- `CdpSession.sendAgent` resolve target/root session reais, valida child sessions observadas e obtém a versão real do browser antes de chamar a decisão Rust. O input enviado contém método, params estruturados, tab/target/session/root/frame quando aplicável, caller e versão de protocolo. Se o bridge estiver ausente, indisponível ou retornar payload malformado, a fronteira falha fechado com `rust-decision-unavailable` antes de `sendCommand`.
- O teste controlado `controlled-browser-admission.test.ts` executa contra Chromium real pinado quando `MODUS_RUN_CONTROLLED_BROWSER_TESTS=1` usando o caminho produtivo do cliente reverse-RPC e o binário `cdp-policy-reverse-server` do crate compartilhado `modus-browser-policy-rpc`: métodos críticos fora do catálogo são negados sem nenhuma chamada ao WebContents, navegação `file:`/`javascript:` é negada antes do dispatch, `DOM.getDocument` positivo atravessa e retorna o documento real, navegação loopback local legítima é preservada e as projeções de eventos expostas permanecem redatadas. O lado servidor Rust também é exercido em teste autenticado de wire loopback.
- A diferencial compartilhada cobre todos os métodos catalogados além dos vetores negativos P1–P5/navegação; TypeScript e Rust comparam `allowed`, `readOnly` e `reason` com a mesma fixture. A reexecução independente exact-main foi concluída em `0d59d972` no run `47726138471`, job `146324748896`, com Chromium pinado `158.0.8127.107` e 2/2 provas controlled-browser reais verdes sem skip.
- A aprovação de script continua fora da decisão de admission e usa re-conferência byte-idêntica do input aprovado via `JSON.stringify` — igualdade estrutural-canônica conservadora: qualquer mutação estrutural do payload, mesmo fora da string executável, invalida a aprovação antes da execução.

## Consequências

- A API Rust atual `decide_cdp_method/decide_cdp_command` não deve ser tratada como contrato produtivo final sem redesenho de input e catálogo.
- Atualizações de Electron/Chromium passam a exigir reauditoria explícita do catálogo.
- Alguns métodos hoje admitidos deixarão de funcionar para o agente; isso é intencional quando tocam filesystem, credenciais, browser-wide state, persistência ou enfraquecimento de segurança.
- A automação legítima de página — navegação http(s), localhost, DOM, input, screenshots, snapshots e `Runtime.evaluate` aprovado — permanece dentro do contrato.
