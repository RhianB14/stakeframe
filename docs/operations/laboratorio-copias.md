# Laboratório de cópias

Em **Teste → Bot → Resultados → Laboratório**, escolha 24 horas, 7 dias ou a sessão completa. Cada recorte começa com o capital virtual configurado. O CSV inclui os limites do período em UTC. Na tela, os horários seguem Brasília.

## Ler os resultados

- As bancas individuais mostram todas as entradas do teste. Cada um dos cinco cenários recebe uma única banca compartilhada. Ao trocar o período ou a categoria, o cálculo recomeça do saldo inicial.
- Abra uma ficha e escolha **Comparar a banca com e sem este tipster**. As duas simulações partem do mesmo saldo e da mesma sequência desde o início da sessão na categoria selecionada. A segunda pula a carteira e recalcula o uso de caixa e volume. A diferença realizada ainda pode mudar quando houver posições abertas. As contribuições individuais não são aditivas.
- A simulação usa só compras aceitas, pela hora de execução. Se ocorrer empate, ordena por carteira e seleção. A taxa entra no custo da compra. O retorno só volta ao saldo na liquidação final, incluindo as vendas parciais. A pior queda mede o recuo do resultado realizado desde o maior valor acumulado. Posições em aberto consomem caixa e ficam fora do lucro realizado.
- O volume disponível limita a repetição de compras no mesmo livro. Sem registro do volume, conta uma compra por seleção e instante. É uma aproximação. A simulação não reconstrói o impacto de uma ordem real no mercado.
- **Uma por seleção** admite uma compra por lado de contrato. **Com confirmação** usa a primeira oportunidade executável após a entrada observada de outra carteira na mesma seleção nos 30 segundos anteriores. Empates ficam de fora. A sobreposição de sinais considera também os 30 segundos seguintes e serve apenas para descrever o grupo.
- **Com fila** e **Somente imediatas** usam o mesmo conjunto monitorado. A segunda opção ignora entradas que passaram pela fila. Compare o caixa, as recusas e o lucro em conjunto. O relatório não tenta executar os sinais que o teste original descartou.
- O custo adicional mede a diferença em centavos por cota entre o preço pago na cópia com a taxa de entrada e o preço do sinal. Um valor positivo indica uma cópia mais cara. A mediana e o percentil 90 partem do horário original do sinal.
- **Execução** usa a primeira oferta observada em até dez segundos após cada alvo de 5, 15, 30 e 60 segundos a partir da entrada. A cobertura distingue uma leitura sem liquidez de uma janela sem coleta.
- **Bitcoin 5 min** separa as fases do contrato pelo início da rodada. Um registro antigo sem identificador só recebe uma rodada inferida se a mesma seleção na conta tiver uma identificação única e compatível. A fila de teste deixa de aceitar entradas ao fim da rodada identificada.
- **Saídas** compara, na mesma compra, a regra do teste, a resolução oficial, a venda a 99,9¢ e a venda proporcional à atividade observada desde o sinal. A parcela remanescente recebe o resultado oficial. Uma sequência incompleta de lotes exclui a comparação. Os cenários continuam acompanhando a resolução após a venda principal.
- **Decisões** usa a hora de origem dos sinais dentro da faixa de odds. As demais seções usam a hora da compra e as liquidações conhecidas no momento da consulta. O relatório do Telegram separa o movimento por encerramento do resultado por data do evento conhecido até o envio.
- O link diário do Telegram fixa a data de entrada em Brasília. A mensagem preserva os limites vigentes no envio. A consulta inclui liquidações conhecidas desde então. A grade de Bitcoin lista as últimas 24 rodadas e calcula a média de todas as rodadas completamente liquidadas no recorte.
- **Estratégias CLUTCH** compara IA, Smart Money e a combinação das duas em contratos encerrados em comum, com valor de entrada e motivo de saída iguais. O índice de Brier mede o erro quadrático médio da probabilidade da IA e dos preços do sinal e de execução antes das taxas frente ao resultado binário oficial. Valores menores representam menor erro nessa amostra. Verifique o tamanho de cada faixa de probabilidade.

## Verificar uma atualização

1. Aplicar a migração `0050_trial_lab.sql` pelo fluxo normal do projeto antes de atualizar API, executor e web. Ela acrescenta três índices. O histórico permanece intacto.
2. Em uma sessão de teste, consultar `/#pm-bot-results?lab=day` e revisar uma entrada nova na ficha do participante. Conferir horário de chegada, fila, custo e saídas. Registros anteriores podem ter cobertura parcial.
3. Conferir os relatórios na fila do Telegram da simulação. O envio segue as configurações existentes. O laboratório não transmite ordens.
4. Para reproduzir a verificação de escala, usar um PostgreSQL descartável de testes, definir `TRIAL_LOAD=1` e executar `tests/integration/polymarket-alerts.test.ts` com `vitest.integration.config.ts`. O cenário cria 21.135 entradas sintéticas de 1.671 carteiras em 6.500 seleções. `TRIAL_LOAD_MS` informa, em ordem, os tempos de consulta do laboratório e do ranking.
