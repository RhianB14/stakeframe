# Validação das estratégias de teste

Em **Teste → Bot → Resultados → Validação**, a consulta usa somente a sessão de simulação da organização autenticada. Os valores estão em dólares virtuais. As alterações em **Simular limites** afetam apenas a reprodução na tela. A atividade das outras sessões, as ordens reais e as configurações de cópia permanecem intactas.

## Como interpretar

- **Risco** reúne seleções pelo identificador público do evento. Remove o sufixo `-more-markets`. Mostra os doze primeiros eventos por exposição, volume ou perda, com até doze seleções de cada evento. Sem identificador, a auditoria busca a mesma seleção na conta e na janela do relatório e só aceita um evento inequívoco. A reprodução de estratégias considera apenas os vínculos conhecidos até a compra. Essa diferença pode alterar o filtro por categoria de uma rodada de Bitcoin. Nomes parecidos não estabelecem um vínculo. Lados opostos entram no custo bruto. O valor pode superar uma única banca, pois cada perfil dispõe de caixa próprio.
- **Custos** separa valor apostado, retorno, taxas de compra e venda e resultado líquido. Para uma posição encerrada, o resultado é retorno menos aposta menos taxas. O ROI usa o custo das encerradas com taxa de entrada. Para as abertas, aparecem custo inicial, taxas, créditos parciais e estimativa de saída integral quando há cotação com menos de cinco minutos. A estimativa parcial fica fora do lucro realizado.
- **Classificação** apresenta os fatores da nota atual e a nota de referência no filtro escolhido. Uma carteira precisa de pelo menos 20 encerradas, lucro líquido positivo e dados financeiros coerentes. A versão 1 exige também um dia anterior sem pendências, preço comparável e ao menos um evento identificado. A leitura permanece preliminar abaixo de 100 encerradas ou sete dias completos. A nota expressa posição relativa no grupo elegível. Ao trocar a categoria, muda também o conjunto de comparação.
- **Estratégias** usa uma única banca para cada cenário independente. As entradas vêm das compras aceitas na simulação individual. O dinheiro de uma posição só volta ao caixa na liquidação. Créditos de vendas parciais não financiam compras intermediárias na reprodução. A composição de perfis ativos é diferente da quantidade de integrantes selecionados.
- **Saúde** exibe o ciclo mais recente, o último evento da fonte, os sinais recentes, a fila da sessão, os atrasos das compras do recorte e as partes dos relatórios. Ausência de sinais e ausência de ciclo têm significados diferentes. O aviso com mais de 90 segundos é indicativo. A consulta usa o horário do servidor e a mesma leitura do restante do painel. Entregas sem confirmação exigem revisão antes de qualquer reenvio.

## Notas e listas

O critério anterior combina lucro, ROI e volume com pesos de 40%, 35% e 25%. A versão 1 usa 20% para ROI, 20% para lucro, 15% para proporção de dias positivos, 10% para quantidade de encerradas, 15% para menor queda do patrimônio realizado, 10% para menor custo extra por cota e 10% para diversificação. Empates usam a posição média do intervalo. Um único elegível recebe 50 pontos. No desempate final contam lucro, volume e carteira.

A queda considera a banca inicial e o pico realizado, em ordem de liquidação. A diversificação é um menos a soma dos quadrados das frações de custo por evento. Entradas sem identificador são atribuídas ao maior grupo apenas para estimar o risco de concentração. A ficha avisa sobre esse caso e omite a conclusão sem o melhor evento. Os dias seguem o horário de Brasília. Sem início do evento, a entrada serve como referência de data.

O trabalhador da simulação tenta criar a lista em uma conexão separada após um ciclo bem-sucedido, no máximo uma vez por minuto. Seleciona até sete dias anteriores à meia-noite de Brasília. Só usa as liquidações anteriores ao corte. O registro guarda a hora efetiva da leitura, a versão, as origens dos participantes, as regras de preço e capital, os limites e os integrantes selecionados. O primeiro registro por sessão e data prevalece.

A comparação começa no instante efetivo de captura. Entradas de sinais anteriores ficam fora mesmo se saírem da fila mais tarde. A janela padrão dura sete dias, com opção cumulativa de onze dias. As liquidações posteriores atualizam o resultado das entradas daquele período. A lista original permanece fixa. O painel sinaliza mudanças na composição ou nas regras em relação ao corte. A comparação principal é o Top 20 novo contra o Top 20 anterior. Os demais cenários são exploratórios.

## Limites da interpretação

- Os nove limites são opcionais. Zero desliga cada limite. As perdas usam o resultado realizado por dia e semana iniciada na segunda-feira em Brasília. O teto de posições usa quantidade inteira. O código de liga é inferido do evento quando reconhecido. Um limite que dependa de dado ausente classifica a entrada em **Sem dados**.
- A confirmação exige duas carteiras distintas na mesma seleção, com uma execução estritamente anterior em até 30 segundos. A base não comprova independência entre operadores. O horizonte de 24 horas usa o início conhecido do jogo. O fim da rodada de Bitcoin de cinco minutos é exclusivo.
- Uma oferta observada tem capacidade compartilhada dentro do cenário. Para registros antigos sem identificação do livro, admite-se uma utilização por seleção e instante. O histórico de entradas aceitas não permite reconstruir todas as oportunidades descartadas ou a liquidez futura.
- Os resumos por hora e diários distinguem entradas do período de apostas mais antigas liquidadas agora. A lista identificada é a mais antiga ainda em acompanhamento, por até onze dias. O resumo agrega as bancas individuais e direciona ao comparativo de bancas compartilhadas.
- O painel ainda depende de validação prospectiva e do monitoramento externo da infraestrutura. Recursos da VPS, falhas da API e ordens reais em conciliação exigem consulta operacional separada.

## Implantação e retorno

1. Conferir a revisão aprovada e a cópia de segurança. Aplicar a migração aditiva `0051_trial_cohorts.sql` antes dos novos serviços. A tabela de listas pertence à sessão por chave estrangeira. As três colunas de entrega admitem nulos para preservar o histórico.
2. Atualizar API, trabalhador e web nessa ordem. Verificar a sessão em modo Teste, avanço dos ciclos, primeira lista elegível, separação entre contas, partes do Telegram e ausência de ordens reais.
3. Se houver regressão, restaurar os binários anteriores e manter as estruturas aditivas. Preservar a sessão de teste, os dados de entrega e as listas já registradas.
4. Para repetir o ensaio de volume, usar somente PostgreSQL descartável com `TEST_DATABASE_URL` e `TRIAL_LOAD=1`. Executar `tests/integration/polymarket-alerts.test.ts` com a configuração de integração. A massa gerada contém 2.412 carteiras, 24.491 posições encerradas e 4.156 abertas. Os tempos e a memória residente antes e depois da consulta são medidas locais do processo de teste.
