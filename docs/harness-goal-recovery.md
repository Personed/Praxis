# Continuidade e verificação de objetivos

O objetivo ativo pertence à sessão. A autorização para executar ferramentas pertence ao turno. Um pedido novo do usuário tem prioridade. A lista de tarefas de um turno anterior não dispara uma continuação por conta própria.

## Como a memória é recuperada

Uma referência como `src/billing.ts` ou uma função como `purgeInvoices()` escrita entre crases pode recuperar uma decisão antiga vinculada a essa evidência. O planejador e a recuperação adaptativa recebem as mesmas pistas. A extração examina até 8.000 caracteres do pedido e prioriza os anexos no limite de 32 caminhos e 32 símbolos. Não abre arquivos, não chama funções e mantém os filtros de projeto, validade e revisão. Uma paráfrase sem termos em comum nem referência concreta ainda pode perder a decisão.

## Quando o objetivo pode ser concluído

1. O agente principal consulta `get_goal` para recuperar os critérios, exclusões e condições de parada. O lembrete no prompt só informa a existência do objetivo e o número de critérios. Os textos persistidos não viram instruções automáticas.
2. `complete_goal` recebe uma proposta. Cada critério requer uma evidência distinta, na ordem original. Repetir o mesmo texto com espaços ou caixa diferentes não basta.
3. O runtime examina a entrega e os eventos do próprio turno. Obrigações reconhecidas de teste, tipos, lint e build precisam de evidência positiva na revisão final. O texto de um objetivo não lança comandos. Afirmações livres, como a qualidade de uma explicação, ainda dependem de revisão.
4. O estado do objetivo e o encerramento do run são gravados juntos. Caso a comprovação esteja pendente, o objetivo permanece ativo. O evento de entrega inclui `goal_evidence_pending`. Um turno encerrado não equivale a um objetivo cumprido.

## Recuperação após uma falha

O primeiro retorno ao modelo serve para diagnóstico. Há no máximo um retorno extra de verificação, identificado pelo evento `harness.continuation` com `attempt=2` e `reasonCode=goal_recheck`. Ele exige um objetivo ativo no modo Build, um único check obrigatório que falhou com código de saída, uma configuração npm reconhecida e um checkpoint Git válido. O runtime precisa observar uma edição bem-sucedida após o diagnóstico, uma mudança real de revisão e cobertura dos arquivos pelo mesmo script.

O último retorno oferece somente a consulta do objetivo, a submissão de evidência e uma tentativa de `terminal_run` em primeiro plano com o comando canônico. O fluxo normal de permissões continua obrigatório. A troca de diretório, a restauração de checkpoint, a alteração de configuração ou revisão, uma recusa de permissão e nova entrada do usuário interrompem a recuperação nos respectivos pontos de verificação. Uma falha de compactação não dispara outra chamada ao modelo.

## Limites e reprodução

A proteção `MODUS_REPEAT_GUARDS` continua opcional. A detecção considera o sufixo recente da sequência. Para ciclos de três e quatro passos exige argumentos repetidos, o mesmo resultado por posição e ausência de avanço da tarefa. Uma chamada nova ou um resultado diferente permite mudar de estratégia. O núcleo Rust e o desktop consomem as mesmas entradas de paridade.

Na raiz do repositório, com as dependências instaladas, execute os testes offline.

```sh
node_modules/.bin/vitest run --maxWorkers=1 apps/desktop/src/main/agent/pi-sdk-runtime.test.ts apps/desktop/src/main/agent/tools/goal-tools.test.ts apps/desktop/src/main/agent/runtime-helpers.test.ts apps/desktop/src/main/agent/harness/guards/guards.test.ts apps/desktop/src/main/agent/agent-runtime-rust-parity.test.ts
cargo test --locked -p modus-agent-runtime
```

O cenário de 24 turnos usa o SDK Pi com respostas roteirizadas e pressão de contexto simulada. Ele observa a compactação do SDK, recria o runtime, verifica a recuperação das restrições e encerra o objetivo. Para medir qualidade de raciocínio, custo e produtividade, siga a [avaliação com inferência real](harness-quality-evaluation.md) e mantenha os dois conjuntos de tarefas separados.
