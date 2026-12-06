# REV-003 hidden-view — contrato/design da interface `reviewRunBrowserDriver`

Data: 2026-12-06. Estado: `driver_controls_implemented_not_executed_not_evidence`. Este documento não executa probe, não produz evidência e não altera READY/homologação. A homologação final permanece **scoped to Linux x64 by owner decision; multiplatform documented out of scope**.

## Interface mínima

O driver probe-side é a ponte que usa obrigatoriamente o caminho produtivo `ReviewRunBrowserRunner`:

```ts
runScenario(scenarioPlan): Promise<{ captureDir: string; tracePath: string }>
```

`scenarioPlan` é o plano congelado emitido por `orchestrate-rev003-hidden-view-probe.mjs`. O driver não pode aceitar diretório pré-empacotado nem claim textual como substituto da execução produtiva.

## Matriz factual obrigatória

| estado | mecanismo comandável | confirmação factual independente |
| --- | --- | --- |
| `tab_deselected` | selecionar outra aba no host real | estado factual de seleção da tab + evento `tab_deselected` hidden |
| `panel_suppressed_by_overlay` | mostrar overlay real que suprime o painel | observação DOM do overlay/painel + evento correspondente |
| `window_minimized` | minimizar a janela Tauri real | estado nativo minimized + evento `window_minimized` |
| `window_hidden` | ocultar a janela Tauri real | estado nativo hidden + evento `window_hidden` |
| `native_set_visible_false` | chamar `setVisible(false)` na view nativa | estado nativo/CDP de visibilidade + evento `native_set_visible_false` |
| `conversation_switched` | trocar conversa ativa na mesma ReviewRun | relatório validado de conversa anterior/nova + evento `conversation_switched` |

## Invariante anti-assunção

Toda transição precisa ser factualmente verificável por observável independente; nenhum cenário pode ser considerado executado apenas porque um comando foi enviado. Se a confirmação factual estiver ausente, divergente ou não correlacionada à mesma `reviewRunId`/`captureSessionId`, o cenário não valida.

O evento hidden no log factual de captura precisa carregar:

```json
{
  "factualConfirmation": {
    "mechanism": "<transitionControl exato do scenarioPlan>",
    "evidence": {
      "observable": "<observável independente usado>",
      "observation": "<fato medido que confirmou a transição>"
    },
    "independentObservable": true,
    "confirmed": true,
    "reviewRunId": "<mesma review run>",
    "captureSessionId": "<mesma capture session>"
  }
}
```

O validador/empacotador probe-side não aceita ausência, divergência de mecanismo, confirmação não independente, `confirmed !== true` ou quebra de correlação de identidade. Esses casos não entram no documento de evidência e nunca podem ser reinterpretados como passe.

## Classificação fail-closed

- `proof_pass`: somente o outcome de cenário positivo depois de transição factualmente confirmada e de continuidade/artefatos/bytes/metadados/validação passarem; não é READY nem homologação.
- `proof_failed`: a transição foi induzida/confirmada, mas captura, continuidade, artefatos, bytes, metadados ou validação falharam.
- `infrastructure_inconclusive`: a transição ou sua confirmação independente não pôde ser induzida/observada por causa de infraestrutura.
- `infrastructure_inconclusive` nunca conta como prova, nunca vira `proof_pass` e quebra contagem de passes consecutivos.

Para a matriz de seis cenários, a composição adicional `createReviewRunHiddenViewScenarioDriver` resolve os fatos de execução cenário a cenário imediatamente antes do dispatch. Isso evita reutilizar uma attempt já settled como se a matriz inteira fosse uma única execução; admissão das ReviewRuns e controles negativos continuam fora dessa fronteira. A fronteira probe-side agora expõe `proofOutcome` no vocabulário do contrato (`proof_failed`/`infrastructure_inconclusive`) e `createReviewRunHiddenViewDriver` compõe o driver com o boundary produtivo `createReviewRunBrowserRunner`; a composição não admite ReviewRun, não executa probe e não produz evidência. A implementação desta linha adiciona `ReviewRunHiddenViewDriver` e passos factuais no `ReviewRunBrowserRunner` para os seis estados, incluindo controle real de aba/overlay/janela/conversa, confirmação por observável independente quando aplicável, evento correlacionado por `reviewRunId`/`captureSessionId` e classificação `proof_failed`/`infrastructure_inconclusive`. Isso é driver end-to-end instrumentado, não execução de probe, não evidência e não homologação.
